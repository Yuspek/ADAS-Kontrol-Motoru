const MAX_SPEED = 160;
const ARC_MAX = 480; // 270 derece yay uzunluğu (r=102 için)
const SPEED_LIMITS = [50, 70, 90];

let currentState = {
  accEnabled: false,
  accSetSpeed: 70,
  speedLimitIdx: 1,
  laneCount: 3,
  fuel: 88.0,
  temp: 88.0,
  roadScrollMeters: 0,
  scanPulse: 0,
  lastFrameTime: performance.now(),
  vis: {
    speed_kmh: 65.0,
    lead_speed_kmh: 52.0,
    radar_distance: 48.0,
    ego_lateral_pos: 0.0,
    lead_lateral_pos: 0.0,
    cam_lateral: 0.0,
    steer_angle: 0.0,
    ambient_z1: 68.0
  },
  latestSensor: {
    speed_kmh: 65.0,
    lead_car_speed_kmh: 52.0,
    speed_limit: 70,
    radar_distance: 48.0,
    lane_count: 3,
    ego_lane: 0,
    lane_offset: 0.0,
    ego_lateral_pos: 0.0,
    lead_lateral_pos: 0.0,
    lead_in_ego_lane: true,
    cut_in_active: false,
    cut_in_direction: "Yok",
    obstacle_type: "Yok",
    obstacle_distance: 100.0,
    is_gas_pressed: false,
    is_brake_pressed: false,
    left_signal: false,
    right_signal: false,
    acc_enabled: false,
    acc_set_speed: 70.0
  },
  latestAdas: {
    aeb_active: false,
    driver_override: false,
    ttc_seconds: 999.0,
    lead_target_locked: true,
    calculated_lead_speed_kmh: 52.0,
    following_time_seconds: 2.65,
    following_status_level: "Guvenli",
    cut_in_warning: false,
    cut_in_direction: "Yok",
    acc_active: false,
    acc_mode: "Kapali",
    acc_brake_demand: 0.0,
    suspension_stiffness: 50,
    suspension_mode: "Normal",
    speed_warning: false,
    speed_overshoot: 0.0,
    ldw_warning: false,
    ldw_suppressed: false
  }
};

// Dikey segment barları oluştur (Yakıt & Sıcaklık)
function initSegmentedBar(id, count = 18) {
  const el = document.getElementById(id);
  el.innerHTML = "";
  for (let i = 0; i < count; i++) {
    const seg = document.createElement("div");
    seg.className = "seg";
    el.appendChild(seg);
  }
}

function updateSegmentedBar(id, ratio, warnLow = false) {
  const segs = document.querySelectorAll(`#${id} .seg`);
  const activeCount = Math.round(Math.max(0, Math.min(1, ratio)) * segs.length);
  segs.forEach((seg, idx) => {
    seg.className = "seg";
    if (idx < activeCount) {
      if (warnLow && ratio < 0.2) seg.classList.add("crit");
      else if (!warnLow && ratio > 0.82) seg.classList.add("crit");
      else if ((!warnLow && ratio > 0.68) || (warnLow && ratio < 0.35)) seg.classList.add("warn");
      else seg.classList.add("on");
    }
  });
}

// Kadran çizgilerini ve sayılarını oluştur
function buildTicks(groupId, maxVal, step, isRpm = false) {
  const g = document.getElementById(groupId);
  g.innerHTML = "";
  for (let v = 0; v <= maxVal; v += step) {
    const angleDeg = 135 + (v / maxVal) * 270;
    const rad = (angleDeg * Math.PI) / 180;
    const x1 = 130 + Math.cos(rad) * 90;
    const y1 = 130 + Math.sin(rad) * 90;
    const x2 = 130 + Math.cos(rad) * 99;
    const y2 = 130 + Math.sin(rad) * 99;
    const tx = 130 + Math.cos(rad) * 76;
    const ty = 130 + Math.sin(rad) * 76 + 4;

    const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
    line.setAttribute("x1", x1);
    line.setAttribute("y1", y1);
    line.setAttribute("x2", x2);
    line.setAttribute("y2", y2);
    line.setAttribute("class", "tick-line");
    g.appendChild(line);

    const text = document.createElementNS("http://www.w3.org/2000/svg", "text");
    text.setAttribute("x", tx);
    text.setAttribute("y", ty);
    text.setAttribute("text-anchor", "middle");
    text.setAttribute("class", "tick-label");
    text.textContent = isRpm ? v : v;
    g.appendChild(text);
  }
}

// Kırmızı hız limiti tabelasını kadran üzerinde doğru açıya yerleştir
function updateTsrMarker(limit) {
  const angleDeg = 135 + (Math.min(limit, MAX_SPEED) / MAX_SPEED) * 270;
  const rad = (angleDeg * Math.PI) / 180;
  const cx = 130 + Math.cos(rad) * 112;
  const cy = 130 + Math.sin(rad) * 112;
  const marker = document.getElementById("tsrMarker");
  marker.querySelector("circle").setAttribute("cx", cx);
  marker.querySelector("circle").setAttribute("cy", cy);
  const txt = document.getElementById("tsrVal");
  txt.setAttribute("x", cx);
  txt.setAttribute("y", cy + 4);
  txt.textContent = limit;
}

// Retina / HiDPI Tam Çözünürlük Senkronizasyonu (Bulanıklığı tamamen ortadan kaldırır)
function syncHiDpiCanvas(canvas) {
  const rect = canvas.getBoundingClientRect();
  const cssW = Math.max(320, Math.round(rect.width));
  const cssH = Math.max(200, Math.round(rect.height));
  // En az 2x süper-örnekleme + Retina DPR ile jilet keskinliğinde vektör çizim
  const dpr = Math.min(3, Math.max(2, window.devicePixelRatio || 2));
  const targetW = Math.round(cssW * dpr);
  const targetH = Math.round(cssH * dpr);

  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  return { ctx, w: cssW, h: cssH };
}

function roundRectPath(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

function getLaneName(egoLane, laneCount) {
  if (egoLane === 0) return "Orta Şerit";
  if (laneCount === 5) {
    if (egoLane === -2) return "En Sol Şerit";
    if (egoLane === -1) return "Sol İç Şerit";
    if (egoLane === 1) return "Sağ İç Şerit";
    if (egoLane === 2) return "En Sağ Şerit";
  }
  return egoLane < 0 ? "Sol Şerit" : "Sağ Şerit";
}

function getFollowColorInfo(statusLevel) {
  if (statusLevel === "Kritik") {
    return {
      hex: "#ef4444",
      wire: "#f87171",
      rgbaFill: "rgba(239, 68, 68, 0.24)",
      rgbaSoft: "rgba(239, 68, 68, 0.02)",
      bodyFill: "rgba(127, 29, 29, 0.55)",
      cssClass: "follow-red",
      label: "KRİTİK MESAFE!"
    };
  }
  if (statusLevel === "Yaklasma") {
    return {
      hex: "#facc15",
      wire: "#fde047",
      rgbaFill: "rgba(250, 204, 21, 0.20)",
      rgbaSoft: "rgba(250, 204, 21, 0.02)",
      bodyFill: "rgba(113, 63, 18, 0.52)",
      cssClass: "follow-yellow",
      label: "YAKLAŞIYOR"
    };
  }
  if (statusLevel === "Acik") {
    return {
      hex: "#00e5ff",
      wire: "#67e8f9",
      rgbaFill: "rgba(0, 229, 255, 0.14)",
      rgbaSoft: "rgba(0, 229, 255, 0.01)",
      bodyFill: "rgba(15, 35, 60, 0.55)",
      cssClass: "follow-clear",
      label: "ŞERİT AÇIK"
    };
  }
  return {
    hex: "#22c55e",
    wire: "#4ade80",
    rgbaFill: "rgba(34, 197, 94, 0.20)",
    rgbaSoft: "rgba(34, 197, 94, 0.01)",
    bodyFill: "rgba(20, 83, 45, 0.50)",
    cssClass: "follow-green",
    label: "GÜVENLİ"
  };
}

// ============================================================================
// 3B HOLOGRAM TRAFİK / LİDER ARAÇ ÇİZİMİ (Volümetrik Cam + Wireframe Kontur)
// ============================================================================
function drawHologramTargetCar(ctx, cx, bottomY, carW, opts = {}) {
  const carH = carW * 0.70;
  const topY = bottomY - carH;
  const wireColor = opts.wireColor || "#38bdf8";
  const bodyFill = opts.bodyFill || "rgba(14, 30, 56, 0.62)";
  const glowColor = opts.glowColor || "rgba(0, 229, 255, 0.35)";

  ctx.save();

  // 1. Holografik taban projeksiyon halkası
  const baseGlow = ctx.createRadialGradient(cx, bottomY - 2, carW * 0.06, cx, bottomY - 2, carW * 0.62);
  baseGlow.addColorStop(0, glowColor);
  baseGlow.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = baseGlow;
  ctx.beginPath();
  ctx.ellipse(cx, bottomY - 2, carW * 0.62, carH * 0.18, 0, 0, Math.PI * 2);
  ctx.fill();

  // 2. Lastik silüetleri (yarı saydam koyu siber blok)
  const tireW = Math.max(2.5, carW * 0.15);
  const tireH = Math.max(3.5, carH * 0.25);
  ctx.fillStyle = "rgba(5, 10, 20, 0.85)";
  ctx.strokeStyle = wireColor;
  ctx.lineWidth = 0.8;
  roundRectPath(ctx, cx - carW * 0.47, bottomY - tireH, tireW, tireH, 1.5);
  ctx.fill();
  ctx.stroke();
  roundRectPath(ctx, cx + carW * 0.47 - tireW, bottomY - tireH, tireW, tireH, 1.5);
  ctx.fill();
  ctx.stroke();

  // 3. Yarı saydam 3B holografik gövde kabuğu
  const hullGrad = ctx.createLinearGradient(cx, topY, cx, bottomY - carH * 0.08);
  hullGrad.addColorStop(0, "rgba(255, 255, 255, 0.10)");
  hullGrad.addColorStop(0.35, bodyFill);
  hullGrad.addColorStop(1, "rgba(6, 12, 24, 0.82)");

  ctx.fillStyle = hullGrad;
  ctx.strokeStyle = wireColor;
  ctx.lineWidth = Math.max(1.1, carW * 0.022);
  ctx.shadowColor = wireColor;
  ctx.shadowBlur = 8;

  ctx.beginPath();
  ctx.moveTo(cx - carW * 0.32, topY);
  ctx.lineTo(cx + carW * 0.32, topY);
  ctx.lineTo(cx + carW * 0.47, topY + carH * 0.44);
  ctx.lineTo(cx + carW * 0.45, bottomY - carH * 0.09);
  ctx.lineTo(cx - carW * 0.45, bottomY - carH * 0.09);
  ctx.lineTo(cx - carW * 0.47, topY + carH * 0.44);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.shadowBlur = 0;

  // 4. İç holografik tel-kafes (wireframe) arka cam ve omuz çizgileri
  ctx.strokeStyle = wireColor;
  ctx.globalAlpha = 0.68;
  ctx.lineWidth = 0.9;
  ctx.beginPath();
  // Arka cam poligonu
  ctx.moveTo(cx - carW * 0.27, topY + carH * 0.10);
  ctx.lineTo(cx + carW * 0.27, topY + carH * 0.10);
  ctx.lineTo(cx + carW * 0.38, topY + carH * 0.42);
  ctx.lineTo(cx - carW * 0.38, topY + carH * 0.42);
  ctx.closePath();
  // Bagaj omuz hattı
  ctx.moveTo(cx - carW * 0.46, topY + carH * 0.45);
  ctx.lineTo(cx + carW * 0.46, topY + carH * 0.45);
  ctx.stroke();
  ctx.globalAlpha = 1.0;

  // 5. Lazer kırmızı stop barları
  const lampY = topY + carH * 0.47;
  const lampW = carW * 0.22;
  const lampH = Math.max(2, carH * 0.09);
  ctx.fillStyle = "#ef4444";
  ctx.shadowColor = "#ef4444";
  ctx.shadowBlur = 7;
  roundRectPath(ctx, cx - carW * 0.44, lampY, lampW, lampH, 1.5);
  ctx.fill();
  roundRectPath(ctx, cx + carW * 0.44 - lampW, lampY, lampW, lampH, 1.5);
  ctx.fill();
  ctx.shadowBlur = 0;

  // 6. Cut-in Sinyali (Yan şeritten kırarken kehribar sinyal)
  if (opts.signalSide && opts.blinkOn) {
    ctx.fillStyle = "#facc15";
    ctx.shadowColor = "#facc15";
    ctx.shadowBlur = 10;
    const sx = opts.signalSide === "right"
      ? cx + carW * 0.31
      : cx - carW * 0.31 - lampW * 0.6;
    roundRectPath(ctx, sx, lampY - 1, lampW * 0.6, lampH * 1.25, 1.5);
    ctx.fill();
    ctx.shadowBlur = 0;
  }

  // 7. Hedef Kilit Köşe Braketleri (Yalnızca kilitli ön araçta)
  if (opts.locked) {
    const pad = Math.max(4, carW * 0.08);
    const bx = cx - carW * 0.5 - pad;
    const by = topY - pad;
    const bw = carW + pad * 2;
    const bh = carH + pad * 1.6;
    const cLen = Math.max(6, carW * 0.16);

    ctx.strokeStyle = wireColor;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    // Sol-Üst
    ctx.moveTo(bx, by + cLen); ctx.lineTo(bx, by); ctx.lineTo(bx + cLen, by);
    // Sağ-Üst
    ctx.moveTo(bx + bw - cLen, by); ctx.lineTo(bx + bw, by); ctx.lineTo(bx + bw, by + cLen);
    // Sol-Alt
    ctx.moveTo(bx, by + bh - cLen); ctx.lineTo(bx, by + bh); ctx.lineTo(bx + cLen, by + bh);
    // Sağ-Alt
    ctx.moveTo(bx + bw - cLen, by + bh); ctx.lineTo(bx + bw, by + bh); ctx.lineTo(bx + bw, by + bh - cLen);
    ctx.stroke();
  }

  ctx.restore();
  return { topY, carH };
}

// ============================================================================
// 3B VOLÜMETRİK HOLOGRAM EGO ARAÇ (Dijital Kokpit / FSD Hologram Görünümü)
// ============================================================================
function drawHologramEgoVehicle(ctx, cx, bottomY, carW, state) {
  const carH = carW * 0.74;
  const topY = bottomY - carH;

  ctx.save();
  ctx.translate(cx, bottomY - carH * 0.35);
  ctx.rotate(state.steerRoll || 0);
  ctx.translate(-cx, -(bottomY - carH * 0.35));

  // 1. Alt Hologram Projeksiyon Halkası & Enerji Tabanı
  const auraColor = state.braking ? "rgba(239, 68, 68, 0.38)" : "rgba(0, 229, 255, 0.28)";
  const baseGrad = ctx.createRadialGradient(cx, bottomY - 4, carW * 0.08, cx, bottomY - 4, carW * 0.68);
  baseGrad.addColorStop(0, auraColor);
  baseGrad.addColorStop(0.65, "rgba(0, 229, 255, 0.08)");
  baseGrad.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = baseGrad;
  ctx.beginPath();
  ctx.ellipse(cx, bottomY - 3, carW * 0.68, carH * 0.22, 0, 0, Math.PI * 2);
  ctx.fill();

  // İnce eliptik sensör halkası
  ctx.strokeStyle = state.braking ? "rgba(239, 68, 68, 0.55)" : "rgba(0, 229, 255, 0.40)";
  ctx.lineWidth = 1.1;
  ctx.setLineDash([6, 5]);
  ctx.beginPath();
  ctx.ellipse(cx, bottomY - 2, carW * 0.60, carH * 0.16, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  // 2. Holografik Arka Lastikler
  const tireW = carW * 0.16;
  const tireH = carH * 0.28;
  ctx.fillStyle = "rgba(4, 9, 19, 0.9)";
  ctx.strokeStyle = "rgba(56, 189, 248, 0.65)";
  ctx.lineWidth = 1.1;
  roundRectPath(ctx, cx - carW * 0.47, bottomY - tireH, tireW, tireH, 4);
  ctx.fill();
  ctx.stroke();
  roundRectPath(ctx, cx + carW * 0.47 - tireW, bottomY - tireH, tireW, tireH, 4);
  ctx.fill();
  ctx.stroke();

  // 3. Yan Aynalar (Hologram kanatçıklar)
  ctx.fillStyle = "rgba(14, 38, 68, 0.78)";
  ctx.strokeStyle = "#38bdf8";
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  ctx.ellipse(cx - carW * 0.42, topY + carH * 0.28, carW * 0.052, carH * 0.04, -0.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.ellipse(cx + carW * 0.42, topY + carH * 0.28, carW * 0.052, carH * 0.04, 0.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // 4. Ana 3B Yarı-Saydam Cam-Hologram SUV/Fastback Gövdesi
  const hullGrad = ctx.createLinearGradient(cx - carW * 0.5, topY, cx + carW * 0.5, bottomY);
  hullGrad.addColorStop(0, "rgba(56, 189, 248, 0.30)");
  hullGrad.addColorStop(0.28, "rgba(14, 42, 76, 0.78)");
  hullGrad.addColorStop(0.50, "rgba(30, 72, 118, 0.82)");
  hullGrad.addColorStop(0.72, "rgba(14, 42, 76, 0.78)");
  hullGrad.addColorStop(1, "rgba(56, 189, 248, 0.26)");

  ctx.fillStyle = hullGrad;
  ctx.strokeStyle = "#00e5ff";
  ctx.lineWidth = 1.6;
  ctx.shadowColor = "rgba(0, 229, 255, 0.65)";
  ctx.shadowBlur = 12;

  ctx.beginPath();
  ctx.moveTo(cx - carW * 0.29, topY);
  ctx.quadraticCurveTo(cx, topY - carH * 0.03, cx + carW * 0.29, topY);
  ctx.lineTo(cx + carW * 0.39, topY + carH * 0.27);
  ctx.quadraticCurveTo(cx + carW * 0.50, topY + carH * 0.46, cx + carW * 0.48, bottomY - carH * 0.18);
  ctx.quadraticCurveTo(cx + carW * 0.47, bottomY - carH * 0.08, cx + carW * 0.37, bottomY - carH * 0.07);
  ctx.lineTo(cx - carW * 0.37, bottomY - carH * 0.07);
  ctx.quadraticCurveTo(cx - carW * 0.47, bottomY - carH * 0.08, cx - carW * 0.48, bottomY - carH * 0.18);
  ctx.quadraticCurveTo(cx - carW * 0.50, topY + carH * 0.46, cx - carW * 0.39, topY + carH * 0.27);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.shadowBlur = 0;

  // 5. Tavan & Arka Cam Holografik Wireframe Yüzeyleri
  const glassGrad = ctx.createLinearGradient(cx, topY + carH * 0.04, cx, topY + carH * 0.44);
  glassGrad.addColorStop(0, "rgba(3, 10, 24, 0.82)");
  glassGrad.addColorStop(0.5, "rgba(8, 28, 54, 0.72)");
  glassGrad.addColorStop(1, "rgba(4, 12, 28, 0.88)");
  ctx.fillStyle = glassGrad;
  ctx.strokeStyle = "rgba(125, 211, 252, 0.75)";
  ctx.lineWidth = 1.05;

  // Panoramik tavan paneli
  ctx.beginPath();
  ctx.moveTo(cx - carW * 0.25, topY + carH * 0.03);
  ctx.lineTo(cx + carW * 0.25, topY + carH * 0.03);
  ctx.lineTo(cx + carW * 0.30, topY + carH * 0.16);
  ctx.lineTo(cx - carW * 0.30, topY + carH * 0.16);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Eğimli arka cam
  ctx.beginPath();
  ctx.moveTo(cx - carW * 0.31, topY + carH * 0.18);
  ctx.lineTo(cx + carW * 0.31, topY + carH * 0.18);
  ctx.lineTo(cx + carW * 0.38, topY + carH * 0.43);
  ctx.quadraticCurveTo(cx, topY + carH * 0.46, cx - carW * 0.38, topY + carH * 0.43);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // İç 3B yapısal tel-kafes (wireframe) omurga çizgileri
  ctx.strokeStyle = "rgba(0, 229, 255, 0.34)";
  ctx.lineWidth = 0.9;
  ctx.beginPath();
  // Merkez omurga çizgisi
  ctx.moveTo(cx, topY + carH * 0.01);
  ctx.lineTo(cx, bottomY - carH * 0.08);
  // Omuz ve difüzör yatay konturları
  ctx.moveTo(cx - carW * 0.45, topY + carH * 0.62);
  ctx.quadraticCurveTo(cx, topY + carH * 0.65, cx + carW * 0.45, topY + carH * 0.62);
  ctx.moveTo(cx - carW * 0.40, bottomY - carH * 0.18);
  ctx.lineTo(cx + carW * 0.40, bottomY - carH * 0.18);
  ctx.stroke();

  // 6. Lazer LED Stop Barı & Fren Işıkları
  const tailY = topY + carH * 0.48;
  const tailH = carH * 0.095;
  const stopColor = state.braking ? "#ff2e2e" : "#ef4444";

  ctx.save();
  ctx.shadowColor = "#ef4444";
  ctx.shadowBlur = state.braking ? 18 : 8;
  ctx.fillStyle = stopColor;

  // Boydan boya ince lazer stop çizgisi
  ctx.fillRect(cx - carW * 0.44, tailY + tailH * 0.25, carW * 0.88, state.braking ? 3.2 : 2.0);

  // Sol ve Sağ LED stop kanatları
  roundRectPath(ctx, cx - carW * 0.46, tailY, carW * 0.23, tailH, 2);
  ctx.fill();
  roundRectPath(ctx, cx + carW * 0.23, tailY, carW * 0.23, tailH, 2);
  ctx.fill();

  if (state.braking) {
    // Üst spoyler fren ışığı
    roundRectPath(ctx, cx - carW * 0.15, topY + carH * 0.165, carW * 0.30, 3, 1.5);
    ctx.fill();
  }
  ctx.restore();

  // 7. Sol / Sağ Dinamik Kehribar Sinyal Darbeleri
  if (state.leftBlink) {
    ctx.save();
    ctx.fillStyle = "#facc15";
    ctx.shadowColor = "#facc15";
    ctx.shadowBlur = 14;
    roundRectPath(ctx, cx - carW * 0.46, tailY + tailH * 0.65, carW * 0.21, tailH * 0.45, 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx - carW * 0.43, topY + carH * 0.28, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  if (state.rightBlink) {
    ctx.save();
    ctx.fillStyle = "#facc15";
    ctx.shadowColor = "#facc15";
    ctx.shadowBlur = 14;
    roundRectPath(ctx, cx + carW * 0.25, tailY + tailH * 0.65, carW * 0.21, tailH * 0.45, 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx + carW * 0.43, topY + carH * 0.28, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  ctx.restore();
}

// ============================================================================
// ANA HOLOGRAM ADAS SAHNESİ (Yüksek Çözünürlüklü Koyu Hologram Görünümü)
// ============================================================================
function renderSimulationFrame(now) {
  const dt = Math.min(0.1, (now - currentState.lastFrameTime) / 1000);
  currentState.lastFrameTime = now;

  const s = currentState.latestSensor;
  const a = currentState.latestAdas;
  const vis = currentState.vis;

  // 60 FPS akıcı interpolasyon
  const lerpRate = Math.min(1, dt * 11.0);
  vis.speed_kmh += (s.speed_kmh - vis.speed_kmh) * lerpRate;
  vis.lead_speed_kmh += ((a.calculated_lead_speed_kmh ?? s.lead_car_speed_kmh) - vis.lead_speed_kmh) * lerpRate;
  vis.radar_distance += (s.radar_distance - vis.radar_distance) * lerpRate;
  vis.ego_lateral_pos += ((s.ego_lateral_pos ?? 0) - vis.ego_lateral_pos) * lerpRate;
  vis.lead_lateral_pos += ((s.lead_lateral_pos ?? 0) - vis.lead_lateral_pos) * lerpRate;
  vis.cam_lateral += (vis.ego_lateral_pos * 0.72 - vis.cam_lateral) * Math.min(1, dt * 6.5);

  const targetRoll = s.steer_left ? -0.025 : s.steer_right ? 0.025 : -(s.lane_offset || 0) * 0.014;
  vis.steer_angle += (targetRoll - vis.steer_angle) * Math.min(1, dt * 8.0);

  const egoMs = vis.speed_kmh / 3.6;
  currentState.roadScrollMeters = (currentState.roadScrollMeters + egoMs * dt) % 12.0;
  currentState.scanPulse = (currentState.scanPulse + dt * 1.4) % 1.0;

  vis.ambient_z1 -= (egoMs - 16.5) * dt * 0.35;
  if (vis.ambient_z1 < 28) vis.ambient_z1 = 86;
  if (vis.ambient_z1 > 90) vis.ambient_z1 = 34;

  const canvas = document.getElementById("actionCam");
  const { ctx, w, h } = syncHiDpiCanvas(canvas);
  ctx.clearRect(0, 0, w, h);

  const horizonY = Math.round(h * 0.28);
  const laneCount = s.lane_count === 5 ? 5 : 3;
  const halfLanes = laneCount / 2;
  const laneWidthBottom = laneCount === 5 ? w * 0.195 : w * 0.275;
  const focal = 11.8;

  function project(lanePos, zMeters) {
    const zClamped = Math.max(1.2, zMeters);
    const persp = focal / (focal + zClamped - 1.5);
    const y = horizonY + persp * (h - horizonY);
    const laneW = laneWidthBottom * persp;
    const x = w * 0.5 + (lanePos - vis.cam_lateral) * laneW;
    return { x, y, persp, laneW };
  }

  // --------------------------------------------------------------------------
  // 1. KOYU HOLOGRAM UZAY ARKA PLANI & SİBER UFUK IŞIMASI (Oyunsu çim/gökyüzü yok)
  // --------------------------------------------------------------------------
  const bgGrad = ctx.createLinearGradient(0, 0, 0, h);
  bgGrad.addColorStop(0, "#02050b");
  bgGrad.addColorStop(0.28, "#061021");
  bgGrad.addColorStop(0.30, "#08162b");
  bgGrad.addColorStop(1, "#030711");
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, w, h);

  // Ufuk çizgisi ince neon camgöbeği lazer ışıması
  const horizonGlow = ctx.createLinearGradient(0, horizonY - 12, 0, horizonY + 14);
  horizonGlow.addColorStop(0, "rgba(0, 229, 255, 0)");
  horizonGlow.addColorStop(0.5, "rgba(0, 229, 255, 0.22)");
  horizonGlow.addColorStop(1, "rgba(0, 229, 255, 0)");
  ctx.fillStyle = horizonGlow;
  ctx.fillRect(0, horizonY - 12, w, 26);

  ctx.strokeStyle = "rgba(0, 229, 255, 0.35)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, horizonY);
  ctx.lineTo(w, horizonY);
  ctx.stroke();

  // Perspektif dış hologram zemin ızgarası (Grid)
  ctx.strokeStyle = "rgba(30, 58, 95, 0.26)";
  ctx.lineWidth = 0.8;
  for (let g = -6; g <= 6; g++) {
    const gt = project(g, 115);
    const gb = project(g, 1.5);
    ctx.beginPath();
    ctx.moveTo(gt.x, gt.y);
    ctx.lineTo(gb.x, gb.y);
    ctx.stroke();
  }
  for (let gz = 8; gz <= 96; gz += 12) {
    const gl = project(-6, gz);
    const gr = project(6, gz);
    ctx.beginPath();
    ctx.moveTo(gl.x, gl.y);
    ctx.lineTo(gr.x, gr.y);
    ctx.stroke();
  }

  // --------------------------------------------------------------------------
  // 2. HOLOGRAM 3 VEYA 5 ŞERİTLİ KORİDOR YÜZEYİ
  // --------------------------------------------------------------------------
  const pTopLeft = project(-halfLanes, 115);
  const pTopRight = project(halfLanes, 115);
  const pBotRight = project(halfLanes, 1.5);
  const pBotLeft = project(-halfLanes, 1.5);

  const roadHoloGrad = ctx.createLinearGradient(0, horizonY, 0, h);
  roadHoloGrad.addColorStop(0, "rgba(8, 22, 44, 0.72)");
  roadHoloGrad.addColorStop(0.5, "rgba(10, 20, 38, 0.88)");
  roadHoloGrad.addColorStop(1, "rgba(7, 13, 26, 0.95)");
  ctx.fillStyle = roadHoloGrad;
  ctx.beginPath();
  ctx.moveTo(pTopLeft.x, pTopLeft.y);
  ctx.lineTo(pTopRight.x, pTopRight.y);
  ctx.lineTo(pBotRight.x, pBotRight.y);
  ctx.lineTo(pBotLeft.x, pBotLeft.y);
  ctx.closePath();
  ctx.fill();

  // Ego aracın oturduğu aktif şeridi hafif camgöbeği/mavi tonla belirginleştir
  const egoLaneCenter = s.ego_lane || 0;
  const elTopL = project(egoLaneCenter - 0.5, 110);
  const elTopR = project(egoLaneCenter + 0.5, 110);
  const elBotR = project(egoLaneCenter + 0.5, 1.5);
  const elBotL = project(egoLaneCenter - 0.5, 1.5);
  ctx.fillStyle = "rgba(0, 229, 255, 0.045)";
  ctx.beginPath();
  ctx.moveTo(elTopL.x, elTopL.y);
  ctx.lineTo(elTopR.x, elTopR.y);
  ctx.lineTo(elBotR.x, elBotR.y);
  ctx.lineTo(elBotL.x, elBotL.y);
  ctx.closePath();
  ctx.fill();

  // Dış yol sınır çizgileri (keskin neon-mavi/beyaz hologram hat)
  [-halfLanes, halfLanes].forEach((edgeB) => {
    const et = project(edgeB, 115);
    const eb = project(edgeB, 1.5);
    ctx.strokeStyle = "rgba(56, 189, 248, 0.55)";
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    ctx.moveTo(et.x, et.y);
    ctx.lineTo(eb.x, eb.y);
    ctx.stroke();
  });

  // İç şerit ayırıcı akıcı perspektif kesikli çizgiler
  const dashCycle = 12.0;
  const dashLen = 4.5;
  for (let b = -halfLanes + 1; b <= halfLanes - 1; b++) {
    ctx.strokeStyle = "rgba(148, 163, 184, 0.45)";
    for (let k = -1; k < 10; k++) {
      const zStart = Math.max(1.6, k * dashCycle - currentState.roadScrollMeters);
      const zEnd = Math.min(110, zStart + dashLen);
      if (zEnd <= 1.7 || zStart >= 108 || zEnd <= zStart) continue;

      const p1 = project(b, zStart);
      const p2 = project(b, zEnd);
      ctx.lineWidth = Math.max(1.0, 2.8 * ((p1.persp + p2.persp) * 0.5));
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
    }
  }

  // --------------------------------------------------------------------------
  // 3. HOLOGRAM TAKİP KORİDORU, RADAR YAYLARI VE AKTİF ŞERİT RAYLARI
  // --------------------------------------------------------------------------
  const followTheme = getFollowColorInfo(a.following_status_level);

  const egoFrontZ = 6.0;
  const carpetEndZ = a.lead_target_locked
    ? Math.max(egoFrontZ + 1.0, Math.min(78, vis.radar_distance))
    : 44.0;
  const targetLat = a.lead_target_locked ? vis.lead_lateral_pos : egoLaneCenter;

  const cNearL = project(vis.ego_lateral_pos - 0.40, egoFrontZ);
  const cNearR = project(vis.ego_lateral_pos + 0.40, egoFrontZ);
  const cFarR = project(targetLat + 0.40, carpetEndZ);
  const cFarL = project(targetLat - 0.40, carpetEndZ);

  const carpetGrad = ctx.createLinearGradient(0, cNearL.y, 0, cFarL.y);
  carpetGrad.addColorStop(0, followTheme.rgbaFill);
  carpetGrad.addColorStop(1, followTheme.rgbaSoft);
  ctx.fillStyle = carpetGrad;
  ctx.beginPath();
  ctx.moveTo(cNearL.x, cNearL.y);
  ctx.lineTo(cNearR.x, cNearR.y);
  ctx.lineTo(cFarR.x, cFarR.y);
  ctx.lineTo(cFarL.x, cFarL.y);
  ctx.closePath();
  ctx.fill();

  // İlerleyen holografik radar tarama yayları (önceki hologram ruhuna uygun)
  for (let i = 1; i <= 3; i++) {
    const waveFrac = ((i / 3) + currentState.scanPulse) % 1.0;
    const waveZ = egoFrontZ + waveFrac * (carpetEndZ - egoFrontZ);
    const waveLat = vis.ego_lateral_pos + (targetLat - vis.ego_lateral_pos) * waveFrac;
    const wl = project(waveLat - 0.34, waveZ);
    const wm = project(waveLat, waveZ + 1.4);
    const wr = project(waveLat + 0.34, waveZ);

    ctx.save();
    ctx.strokeStyle = followTheme.hex;
    ctx.globalAlpha = (1 - waveFrac) * 0.72;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(wl.x, wl.y);
    ctx.quadraticCurveTo(wm.x, wm.y - 4, wr.x, wr.y);
    ctx.stroke();
    ctx.restore();
  }

  // Aktif şeridin sol ve sağ LDW / LKA neon hologram rayları
  const leftViolation = a.ldw_warning && (s.lane_offset || 0) < -0.5;
  const rightViolation = a.ldw_warning && (s.lane_offset || 0) > 0.5;
  const leftSuppressed = a.ldw_suppressed && (s.left_signal || (s.lane_offset || 0) < -0.4);
  const rightSuppressed = a.ldw_suppressed && (s.right_signal || (s.lane_offset || 0) > 0.4);
  const leftRailColor = leftViolation ? "#ef4444" : leftSuppressed ? "#22c55e" : "#00e5ff";
  const rightRailColor = rightViolation ? "#ef4444" : rightSuppressed ? "#22c55e" : "#00e5ff";

  function drawHoloLaneRail(boundaryPos, color, isWarn) {
    const nearP = project(boundaryPos, 1.6);
    const farP = project(boundaryPos, 54.0);
    const grad = ctx.createLinearGradient(nearP.x, nearP.y, farP.x, farP.y);
    grad.addColorStop(0, color);
    grad.addColorStop(0.7, color);
    grad.addColorStop(1, "rgba(0, 229, 255, 0)");

    ctx.save();
    ctx.strokeStyle = grad;
    ctx.shadowColor = color;
    ctx.shadowBlur = isWarn ? 14 : 9;
    ctx.lineWidth = isWarn ? 4.5 : 3.2;
    ctx.beginPath();
    ctx.moveTo(nearP.x, nearP.y);
    ctx.lineTo(farP.x, farP.y);
    ctx.stroke();
    ctx.restore();
  }

  drawHoloLaneRail(egoLaneCenter - 0.5, leftRailColor, leftViolation);
  drawHoloLaneRail(egoLaneCenter + 0.5, rightRailColor, rightViolation);

  // --------------------------------------------------------------------------
  // 4. HOLOGRAM YOL ANOMALİSİ TARAMASI (Çukur / Tümsek)
  // --------------------------------------------------------------------------
  if (s.obstacle_type && s.obstacle_type !== "Yok" && s.obstacle_distance > 1.5 && s.obstacle_distance < 65) {
    const obsP = project(egoLaneCenter, s.obstacle_distance);
    const rw = Math.max(8, obsP.laneW * 0.26);
    const rh = Math.max(3, rw * 0.26);
    const obsColor = s.obstacle_type === "Cukur" ? "#38bdf8" : "#f59e0b";
    ctx.save();
    ctx.fillStyle = s.obstacle_type === "Cukur" ? "rgba(56, 189, 248, 0.22)" : "rgba(245, 158, 11, 0.25)";
    ctx.strokeStyle = obsColor;
    ctx.shadowColor = obsColor;
    ctx.shadowBlur = 8;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.ellipse(obsP.x, obsP.y, rw, rh, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  // --------------------------------------------------------------------------
  // 5. CUT-IN VEKTÖR YÖRÜNGESİ + HOLOGRAM ÖN ARAÇLAR
  // --------------------------------------------------------------------------
  const blinkPhase = Math.floor(now / 250) % 2 === 0;

  if (s.cut_in_active && Math.abs(vis.lead_lateral_pos - egoLaneCenter) > 0.06 && vis.radar_distance > 5) {
    const startP = project(vis.lead_lateral_pos, Math.max(8, vis.radar_distance));
    const endP = project(egoLaneCenter, Math.max(6, vis.radar_distance - 7));
    ctx.save();
    ctx.strokeStyle = "#facc15";
    ctx.shadowColor = "#facc15";
    ctx.shadowBlur = 8;
    ctx.lineWidth = 2.2;
    ctx.setLineDash([6, 5]);
    ctx.beginPath();
    ctx.moveTo(startP.x, startP.y);
    ctx.quadraticCurveTo((startP.x + endP.x) * 0.5, endP.y - 10, endP.x, endP.y);
    ctx.stroke();
    ctx.restore();
  }

  // Yan şeritte uzak arka plan hologram araç
  const maxLaneIdx = (laneCount - 1) / 2;
  const ambientLane = egoLaneCenter === -maxLaneIdx ? maxLaneIdx : -maxLaneIdx;
  if (Math.abs(ambientLane - vis.lead_lateral_pos) > 0.85 && vis.ambient_z1 > 28) {
    const ambP = project(ambientLane, vis.ambient_z1);
    const ambW = Math.max(16, ambP.laneW * 0.52);
    drawHologramTargetCar(ctx, ambP.x, ambP.y, ambW, {
      wireColor: "rgba(100, 116, 139, 0.7)",
      bodyFill: "rgba(15, 23, 42, 0.5)",
      glowColor: "rgba(56, 189, 248, 0.12)",
      locked: false
    });
  }

  // Öndeki Lider / Cut-in Hologram Araç
  if (vis.radar_distance > 2.5 && vis.radar_distance < 96) {
    const leadP = project(vis.lead_lateral_pos, vis.radar_distance);
    const leadW = Math.max(20, leadP.laneW * 0.56);
    const cutInSignal = s.cut_in_active
      ? (s.cut_in_direction === "Sol" ? "right" : s.cut_in_direction === "Sag" ? "left" : null)
      : null;

    const { topY: leadTopY } = drawHologramTargetCar(ctx, leadP.x, leadP.y, leadW, {
      wireColor: followTheme.wire,
      bodyFill: followTheme.bodyFill,
      glowColor: followTheme.rgbaFill,
      signalSide: cutInSignal,
      blinkOn: blinkPhase,
      locked: a.lead_target_locked
    });

    // Ön araç üstü yüksek çözünürlüklü hologram veri etiketi
    const leadSpeedVal = Math.round(vis.lead_speed_kmh);
    const calloutText = `HEDEF: ${leadSpeedVal} km/s  |  ${vis.radar_distance.toFixed(1)} m`;
    ctx.save();
    ctx.font = "600 10.5px 'Segoe UI', system-ui, sans-serif";
    const tw = ctx.measureText(calloutText).width + 16;
    const th = 19;
    const tx = Math.max(8, Math.min(w - tw - 8, leadP.x - tw / 2));
    const ty = Math.max(horizonY - 26, leadTopY - 25);

    ctx.fillStyle = "rgba(4, 9, 20, 0.86)";
    ctx.strokeStyle = followTheme.hex;
    ctx.lineWidth = 1.2;
    roundRectPath(ctx, tx, ty, tw, th, 4);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#e2e8f0";
    ctx.textAlign = "center";
    ctx.fillText(calloutText, tx + tw / 2, ty + 13);
    ctx.restore();
  }

  // --------------------------------------------------------------------------
  // 6. KENDİ ARACIMIZ (MERKEZ ŞERİTTE 3B HOLOGRAM EGO ARAÇ)
  // --------------------------------------------------------------------------
  const egoP = project(vis.ego_lateral_pos, 4.6);
  const egoCarW = Math.min(w * 0.175, egoP.laneW * 0.62);
  const isBraking = Boolean(s.is_brake_pressed || a.aeb_active || (a.acc_brake_demand && a.acc_brake_demand > 0.06));

  drawHologramEgoVehicle(ctx, egoP.x, egoP.y + 14, egoCarW, {
    braking: isBraking,
    leftBlink: s.left_signal && blinkPhase,
    rightBlink: s.right_signal && blinkPhase,
    steerRoll: vis.steer_angle
  });

  // --------------------------------------------------------------------------
  // 7. KESKİN HOLOGRAM HUD: TAKİP SÜRESİ (YEŞİL / SARI / KIRMIZI) & CUT-IN
  // --------------------------------------------------------------------------
  ctx.save();
  const hudW = 192;
  const hudH = 46;
  const hudX = w - hudW - 10;
  const hudY = 10;

  ctx.fillStyle = "rgba(4, 10, 22, 0.85)";
  ctx.strokeStyle = followTheme.hex;
  ctx.lineWidth = a.following_status_level === "Kritik" ? 2.0 : 1.3;
  roundRectPath(ctx, hudX, hudY, hudW, hudH, 8);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = "#94a3b8";
  ctx.font = "700 9px 'Segoe UI', system-ui, sans-serif";
  ctx.textAlign = "left";
  ctx.fillText("TAKİP MESAFESİ (SANİYE)", hudX + 10, hudY + 15);

  const timeStr = a.lead_target_locked && a.following_time_seconds < 50
    ? `${a.following_time_seconds.toFixed(2)} sn`
    : "-- sn";

  ctx.fillStyle = followTheme.hex;
  ctx.shadowColor = followTheme.hex;
  ctx.shadowBlur = a.following_status_level === "Kritik" ? 10 : 5;
  ctx.font = "800 17px 'Segoe UI', system-ui, sans-serif";
  ctx.fillText(timeStr, hudX + 10, hudY + 37);
  ctx.shadowBlur = 0;

  ctx.font = "700 9.5px 'Segoe UI', system-ui, sans-serif";
  ctx.textAlign = "right";
  ctx.fillText(followTheme.label, hudX + hudW - 10, hudY + 36);
  ctx.restore();

  // Sol üstte Cut-in Hologram Uyarı Etiketi
  if (s.cut_in_active || a.cut_in_warning) {
    ctx.save();
    const dirLabel = (s.cut_in_direction === "Sol" || a.cut_in_direction === "Sol") ? "SOL ŞERİTTEN" : "SAĞ ŞERİTTEN";
    const bannerText = `⚠ ${dirLabel} ARAÇ GİRİŞİ (CUT-IN)`;
    ctx.font = "700 10.5px 'Segoe UI', system-ui, sans-serif";
    const bw = ctx.measureText(bannerText).width + 20;
    const bx = 10;
    const by = 10;

    ctx.fillStyle = "rgba(113, 63, 18, 0.78)";
    ctx.strokeStyle = "#facc15";
    ctx.lineWidth = 1.3;
    roundRectPath(ctx, bx, by, bw, 24, 6);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#fef08a";
    ctx.textAlign = "left";
    ctx.fillText(bannerText, bx + 10, by + 16);
    ctx.restore();
  }

  // AEB Kırmızı Acil Müdahale Vurgusu
  if (a.aeb_active) {
    ctx.fillStyle = "rgba(239, 68, 68, 0.14)";
    ctx.fillRect(0, 0, w, h);
  }

  requestAnimationFrame(renderSimulationFrame);
}

// C++ Backend'e Kontrol Komutu Gönder
async function sendControl(payload) {
  try {
    await fetch("/api/control", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
  } catch (e) {
    // Bağlantı hatası sessizce geçilir
  }
}

// 20 Hz Telemetri Güncellemesi
async function pollTelemetry() {
  try {
    const res = await fetch("/api/telemetry");
    if (!res.ok) throw new Error("HTTP");
    const data = await res.json();
    const s = data.sensor;
    const a = data.adas;

    currentState.latestSensor = s;
    currentState.latestAdas = a;

    document.getElementById("connDot").classList.add("online");
    document.getElementById("connText").textContent = "CANLI (20 Hz)";

    currentState.accEnabled = s.acc_enabled;
    currentState.accSetSpeed = s.acc_set_speed;
    currentState.laneCount = s.lane_count || 3;

    const laneName = getLaneName(s.ego_lane || 0, currentState.laneCount);
    document.getElementById("laneInfoText").textContent = `${currentState.laneCount} Şerit (${laneName})`;
    document.getElementById("simLaneBadge").textContent = `${currentState.laneCount} ŞERİT • ${laneName.toUpperCase()}`;

    // 1. Hız & TSR & ACC
    const speed = Math.round(s.speed_kmh);
    const speedEl = document.getElementById("digitalSpeed");
    speedEl.textContent = speed;
    speedEl.classList.toggle("overspeed", a.speed_warning);

    const speedArcLen = (Math.min(s.speed_kmh, MAX_SPEED) / MAX_SPEED) * ARC_MAX;
    document.getElementById("speedArc").setAttribute("stroke-dasharray", `${speedArcLen} 641`);
    updateTsrMarker(s.speed_limit);

    const accMini = document.getElementById("accMini");
    accMini.textContent = s.acc_enabled ? `ACC: ${Math.round(s.acc_set_speed)} km/s` : "ACC: KAPALI";
    accMini.classList.toggle("active", a.acc_active);

    // 2. Devir (RPM) ve Vites
    const rpm = s.speed_kmh < 1 ? 0.8 : Math.min(7.5, 1.1 + (s.speed_kmh % 32) * 0.14 + (s.is_gas_pressed ? 0.9 : 0));
    const rpmArcLen = (rpm / 8) * ARC_MAX;
    document.getElementById("rpmArc").setAttribute("stroke-dasharray", `${rpmArcLen} 641`);

    const gear = s.speed_kmh < 0.5 && !s.is_gas_pressed ? "P" : "D";
    document.getElementById("activeGear").textContent = gear;
    document.querySelectorAll(".gear-item").forEach(el => {
      el.classList.toggle("active", el.dataset.gear === gear);
    });

    // 3. Yakıt ve Sıcaklık
    if (s.speed_kmh > 1) currentState.fuel = Math.max(5, currentState.fuel - 0.002);
    const targetTemp = s.is_gas_pressed ? 94 : 89;
    currentState.temp += (targetTemp - currentState.temp) * 0.02;
    updateSegmentedBar("fuelBar", currentState.fuel / 100, true);
    updateSegmentedBar("tempBar", (currentState.temp - 40) / 80, false);
    document.getElementById("fuelVal").textContent = `${Math.round(currentState.fuel)}%`;
    document.getElementById("tempVal").textContent = `${Math.round(currentState.temp)}°C`;

    // 4. Sinyaller & Süspansiyon
    document.getElementById("sigLeft").classList.toggle("active", s.left_signal);
    document.getElementById("sigRight").classList.toggle("active", s.right_signal);
    document.getElementById("suspText").textContent = `%${a.suspension_stiffness} ${a.suspension_mode}`;

    // 5. Alt Bilgi Barı: Radar Mesafesi, Ön Araç Hızı ve Renkli Takip Süresi
    const camBox = document.getElementById("cameraBox");
    camBox.classList.toggle("aeb-alarm", a.aeb_active || a.following_status_level === "Kritik");
    camBox.classList.toggle("follow-warn", !a.aeb_active && a.following_status_level === "Yaklasma");

    document.getElementById("radarBadge").textContent = `${s.radar_distance.toFixed(1)} m`;
    const calcLeadSpd = Math.round(a.calculated_lead_speed_kmh ?? s.lead_car_speed_kmh);
    document.getElementById("leadSpeedBadge").textContent = `${calcLeadSpd} km/s`;

    const followBadge = document.getElementById("followingTimeBadge");
    const followTheme = getFollowColorInfo(a.following_status_level);
    followBadge.className = followTheme.cssClass;
    if (a.lead_target_locked && a.following_time_seconds < 50) {
      followBadge.textContent = `${a.following_time_seconds.toFixed(2)} sn (${followTheme.label})`;
    } else {
      followBadge.textContent = "ŞERİT AÇIK";
    }

    // 6. Uyarı Paneli ve ADAS Rozetleri
    const alertBox = document.getElementById("alertBox");
    const alertMsg = document.getElementById("alertMessage");
    alertBox.className = "alert-box";

    if (a.aeb_active) {
      alertBox.classList.add("danger");
      alertMsg.textContent = a.driver_override
        ? "🛑 AEB ACİL FREN — GAZ EZİLDİ (MANUAL OVERRIDE)"
        : `🛑 KRİTİK TAKİP SÜRESİ (${a.following_time_seconds.toFixed(2)} sn) — AEB ACİL FREN DEVREDE!`;
    } else if (a.following_status_level === "Kritik") {
      alertBox.classList.add("danger");
      alertMsg.textContent = `🚨 ÖNDEKİ ARACA ÇOK YAKLAŞILDI! TAKİP SÜRESİ: ${a.following_time_seconds.toFixed(2)} sn`;
    } else if (a.cut_in_warning || s.cut_in_active) {
      alertBox.classList.add("warn");
      alertMsg.textContent = `⚠️ ${s.cut_in_direction.toUpperCase()} ŞERİTTEN ARAÇ ÇIKTI — ÖN HIZ: ${calcLeadSpd} km/s | SÜRE: ${a.following_time_seconds.toFixed(2)} sn`;
    } else if (a.following_status_level === "Yaklasma") {
      alertBox.classList.add("warn");
      alertMsg.textContent = `⚠️ TAKİP MESAFESİ AŞILDI (${a.following_time_seconds.toFixed(2)} sn) — ÖNDEKİ ARACA YAKLAŞILIYOR`;
    } else if (a.ldw_warning) {
      alertBox.classList.add("danger");
      alertMsg.textContent = "⚠️ ŞERİT İHLALİ — SİNYALSİZ KAYMA ALGILANDI";
    } else if (a.speed_warning) {
      alertBox.classList.add("warn");
      alertMsg.textContent = `⚠️ HIZ İHLALİ (+${a.speed_overshoot.toFixed(0)} km/s)`;
    } else if (s.obstacle_type !== "Yok" && s.obstacle_distance < 40) {
      alertBox.classList.add("warn");
      alertMsg.textContent = `🛡️ ${s.obstacle_type.toUpperCase()} (${s.obstacle_distance.toFixed(0)}m) — SÜSPANSİYON %${a.suspension_stiffness}`;
    } else {
      alertMsg.textContent = a.acc_active
        ? `⚡ ACC AKTİF (${a.acc_mode.toUpperCase()}) — TAKİP SÜRESİ GÜVENLİ`
        : "SİSTEM NORMAL — GÜVENLİ SÜRÜŞ";
    }

    document.getElementById("pillAcc").className = "pill" + (a.acc_active ? " active-cyan" : "");
    document.getElementById("pillLdw").className = "pill" + (a.ldw_warning ? " active-red" : a.ldw_suppressed ? " active-cyan" : "");
    document.getElementById("pillAeb").className = "pill" + (a.aeb_active ? " active-red" : "");
    document.getElementById("pillTsr").className = "pill" + (a.speed_warning ? " active-amber" : " active-cyan");
    document.getElementById("pillCutIn").className = "pill" + (
      a.following_status_level === "Kritik"
        ? " active-red"
        : (a.cut_in_warning || s.cut_in_active || a.following_status_level === "Yaklasma")
          ? " active-amber"
          : " active-green"
    );

    // 7. Terminal Logları
    if (Array.isArray(data.logs)) {
      const logEl = document.getElementById("terminalLogs");
      logEl.innerHTML = data.logs
        .map(line => {
          const cls = line.includes("KRİTİK") || line.includes("İHLAL") ? "crit" : line.includes("[ADAS]") ? "adas" : "";
          return `<div class="log-line ${cls}">${line}</div>`;
        })
        .join("");
      logEl.scrollTop = logEl.scrollHeight;
    }
  } catch (err) {
    document.getElementById("connDot").classList.remove("online");
    document.getElementById("connText").textContent = "BAĞLANTI YOK (localhost:8080)";
  }
}

function toggleLaneCount() {
  const nextCount = currentState.laneCount === 3 ? 5 : 3;
  sendControl({ lane_count: nextCount });
}

// Klavye Kısayolları (A/D: Sadece Yön Değiştirme | Q/E: Sadece Sinyal Oklarını Tetikleme)
const pressed = {};
window.addEventListener("keydown", (e) => {
  const k = e.key.toLowerCase();
  if (pressed[k]) return;
  pressed[k] = true;

  if (k === "w" || e.key === "ArrowUp") sendControl({ gas: true });
  else if (e.code === "Space") { e.preventDefault(); sendControl({ brake: true }); }
  else if (k === "a" || e.key === "ArrowLeft") sendControl({ steer_left: true });
  else if (k === "d" || e.key === "ArrowRight") sendControl({ steer_right: true });
  else if (k === "q") {
    const nextLeft = !currentState.latestSensor.left_signal;
    currentState.latestSensor.left_signal = nextLeft;
    if (nextLeft) currentState.latestSensor.right_signal = false;
    sendControl({ left_signal: nextLeft });
  }
  else if (k === "e") {
    const nextRight = !currentState.latestSensor.right_signal;
    currentState.latestSensor.right_signal = nextRight;
    if (nextRight) currentState.latestSensor.left_signal = false;
    sendControl({ right_signal: nextRight });
  }
  else if (k === "1") sendControl({ cut_in: "Sol" });
  else if (k === "2") sendControl({ cut_in: "Sag" });
  else if (k === "l") toggleLaneCount();
  else if (k === "c") sendControl({ acc_enabled: !currentState.accEnabled });
  else if (k === "+" || k === "=") sendControl({ acc_set_speed: currentState.accSetSpeed + 5 });
  else if (k === "-") sendControl({ acc_set_speed: currentState.accSetSpeed - 5 });
});

window.addEventListener("keyup", (e) => {
  const k = e.key.toLowerCase();
  pressed[k] = false;

  if (k === "w" || e.key === "ArrowUp") sendControl({ gas: false });
  else if (e.code === "Space") sendControl({ brake: false });
  else if (k === "a" || e.key === "ArrowLeft") sendControl({ steer_left: false });
  else if (k === "d" || e.key === "ArrowRight") sendControl({ steer_right: false });
});

// Buton Olayları
document.getElementById("btnCutInLeft").onclick = () => sendControl({ cut_in: "Sol" });
document.getElementById("btnCutInRight").onclick = () => sendControl({ cut_in: "Sag" });
document.getElementById("btnLaneToggle").onclick = () => toggleLaneCount();
document.getElementById("btnAcc").onclick = () => sendControl({ acc_enabled: !currentState.accEnabled });
document.getElementById("btnAccUp").onclick = () => sendControl({ acc_set_speed: currentState.accSetSpeed + 5 });
document.getElementById("btnAccDown").onclick = () => sendControl({ acc_set_speed: currentState.accSetSpeed - 5 });
document.getElementById("btnPothole").onclick = () => sendControl({ spawn_obstacle: "Cukur", distance: 40.0 });
document.getElementById("btnBump").onclick = () => sendControl({ spawn_obstacle: "Tumsek", distance: 40.0 });
document.getElementById("btnSpeedLimit").onclick = () => {
  currentState.speedLimitIdx = (currentState.speedLimitIdx + 1) % SPEED_LIMITS.length;
  sendControl({ set_speed_limit: SPEED_LIMITS[currentState.speedLimitIdx] });
};
document.getElementById("btnReset").onclick = () => {
  currentState.fuel = 88.0;
  sendControl({ reset: true });
};

// Başlat
initSegmentedBar("fuelBar");
initSegmentedBar("tempBar");
buildTicks("speedTicks", MAX_SPEED, 20, false);
buildTicks("rpmTicks", 8, 1, true);
requestAnimationFrame(renderSimulationFrame);
setInterval(pollTelemetry, 50);
