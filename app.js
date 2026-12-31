(() => {
  "use strict";

  const MATCH_THRESHOLD = 62.0;
  const GRID_SIZE = 16;
  const LUM_DIM = GRID_SIZE * GRID_SIZE; // 256
  const REQUIRED_ENROLL_SAMPLES = 3;
  const REQUIRED_MATCH_FRAMES = 3;
  const ATTENDANCE_LOCATION = {
    latitude: -6.9884131,
    longitude: 110.3822467,
    radiusMeters: 100,
  };

  const cfg = window.HADIRFACE_CONFIG || {};
  const isConfigured =
    typeof cfg.SUPABASE_URL === "string" &&
    cfg.SUPABASE_URL.startsWith("https://") &&
    !cfg.SUPABASE_URL.includes("YOUR_PROJECT_ID") &&
    typeof cfg.SUPABASE_ANON_KEY === "string" &&
    cfg.SUPABASE_ANON_KEY.trim().length > 10 &&
    !cfg.SUPABASE_ANON_KEY.startsWith("YOUR_");

  const supabase = isConfigured
    ? window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY)
    : null;

  const state = {
    isRegister: false,
    session: null,
    profile: null,
    records: [],
    filter: "ALL",
    scannerMode: null, // "ENROLL" | "CHECK_IN" | "CHECK_OUT"
    stream: null,
    scanTimer: null,
    samples: [],
    matchStreak: 0,
    mismatchStreak: 0,
    readyDescriptor: null,
    readyConfidence: 0,
    readyThumbDataUrl: null,
    scanDone: false,
  };

  // DOM helpers
  const $ = (id) => document.getElementById(id);

  function showToast(message, type = "") {
    const el = $("toast");
    el.textContent = message;
    el.className = `toast ${type}`.trim();
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.add("hidden"), 3500);
  }

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function todayKey() {
    const d = new Date();
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function distanceMeters(from, to) {
    const earthRadius = 6371000;
    const toRad = (value) => (value * Math.PI) / 180;
    const latDelta = toRad(to.latitude - from.latitude);
    const lonDelta = toRad(to.longitude - from.longitude);
    const a =
      Math.sin(latDelta / 2) ** 2 +
      Math.cos(toRad(from.latitude)) *
        Math.cos(toRad(to.latitude)) *
        Math.sin(lonDelta / 2) ** 2;
    return earthRadius * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function getAttendanceLocation() {
    if (!navigator.geolocation) {
      return Promise.reject(new Error("Browser tidak mendukung lokasi GPS."));
    }
    return new Promise((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(
        (position) => {
          const current = {
            latitude: position.coords.latitude,
            longitude: position.coords.longitude,
          };
          const distance = distanceMeters(current, ATTENDANCE_LOCATION);
          if (distance > ATTENDANCE_LOCATION.radiusMeters) {
            reject(new Error(`Absensi hanya dapat dilakukan dalam radius ${ATTENDANCE_LOCATION.radiusMeters} meter dari Boai TCM Health.`));
            return;
          }
          resolve({ ...current, accuracy: position.coords.accuracy, distance });
        },
        () => reject(new Error("Izin lokasi ditolak atau lokasi tidak dapat dibaca. Aktifkan GPS lalu coba lagi.")),
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
      );
    });
  }

  function formatTimeIso(iso) {
    if (!iso) return "--:--";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "--:--";
    return new Intl.DateTimeFormat("id-ID", {
      timeZone: "Asia/Jakarta",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(d);
  }

  function formatDateKey(key) {
    try {
      const [y, m, d] = key.split("-").map(Number);
      const dt = new Date(y, m - 1, d);
      return dt.toLocaleDateString("id-ID", {
        weekday: "short",
        day: "2-digit",
        month: "short",
        year: "numeric",
      });
    } catch {
      return key;
    }
  }

  function formatDuration(mins) {
    const m = Math.max(0, Number(mins) || 0);
    const h = Math.floor(m / 60);
    const rem = m % 60;
    if (h > 0 && rem > 0) return `${h}j ${rem}m`;
    if (h > 0) return `${h} jam`;
    return `${rem} mnt`;
  }

  function computeLateMinutes(startHour, startMinute) {
    const now = new Date();
    const shift = new Date(now.getFullYear(), now.getMonth(), now.getDate(), startHour, startMinute, 0, 0);
    const diff = now.getTime() - shift.getTime();
    return diff > 0 ? Math.floor(diff / 60000) : 0;
  }

  function initials(name) {
    return (name || "HF")
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((s) => (s[0] || "").toUpperCase())
      .join("") || "HF";
  }

  function avatarKey(uid) {
    return `hadirface_avatar_${uid}`;
  }

  function renderAvatar(el, uid, fullName) {
    const saved = uid ? localStorage.getItem(avatarKey(uid)) : null;
    if (saved) {
      el.innerHTML = `<img src="${saved}" alt="Foto wajah" />`;
    } else {
      el.textContent = initials(fullName);
    }
  }

  // Live clock ticker
  function tickClock() {
    const now = new Date();
    const clockStr = `${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`;
    const dateStr = now.toLocaleDateString("id-ID", {
      weekday: "long",
      day: "2-digit",
      month: "long",
      year: "numeric",
    });
    if ($("live-clock")) $("live-clock").textContent = clockStr;
    if ($("live-date")) $("live-date").textContent = dateStr;
    if ($("scanner-clock")) $("scanner-clock").textContent = clockStr;
  }
  tickClock();
  setInterval(tickClock, 1000);

  // Config indicator
  const badge = $("config-badge");
  if (isConfigured) {
    badge.textContent = "Supabase Siap";
    badge.classList.add("ok");
  } else {
    badge.textContent = "Perlu config.js";
    badge.classList.add("warn");
    $("config-warning").classList.remove("hidden");
  }

  // Auth mode switch
  function setAuthMode(register) {
    state.isRegister = register;
    $("tab-login").classList.toggle("active", !register);
    $("tab-register").classList.toggle("active", register);
    $("name-field").classList.toggle("hidden", !register);
    $("auth-submit").textContent = register ? "Daftar Akun Baru" : "Masuk";
    $("auth-feedback").classList.add("hidden");
  }
  $("tab-login").addEventListener("click", () => setAuthMode(false));
  $("tab-register").addEventListener("click", () => setAuthMode(true));

  function showAuthFeedback(msg, isSuccess = false) {
    const el = $("auth-feedback");
    el.textContent = msg;
    el.className = `feedback ${isSuccess ? "success" : ""}`.trim();
  }

  function authErrorMessage(err) {
    const code = String(err?.code || "").toLowerCase();
    const message = String(err?.message || "").toLowerCase();
    if (code === "email_rate_limit_exceeded" || message.includes("email rate limit")) {
      return "Batas pengiriman email Supabase sudah tercapai. Tunggu beberapa saat, lalu coba lagi. Untuk penggunaan rutin, aktifkan SMTP khusus di Supabase.";
    }
    if (code === "over_email_send_rate_limit") {
      return "Supabase membatasi pengiriman email sementara. Tunggu beberapa menit sebelum mencoba lagi.";
    }
    return err?.message || "Gagal autentikasi dengan Supabase.";
  }

  $("auth-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!supabase) {
      showAuthFeedback("Isi web/config.js dengan SUPABASE_URL dan SUPABASE_ANON_KEY terlebih dahulu.");
      return;
    }
    const email = $("auth-email").value.trim();
    const password = $("auth-password").value;
    const fullName = $("auth-name").value.trim();

    if (state.isRegister && !fullName) {
      showAuthFeedback("Nama lengkap wajib diisi.");
      return;
    }
    if (!email || !email.includes("@")) {
      showAuthFeedback("Masukkan alamat email yang valid.");
      return;
    }
    if (password.length < 6) {
      showAuthFeedback("Kata sandi minimal 6 karakter.");
      return;
    }

    const submitBtn = $("auth-submit");
    submitBtn.disabled = true;
    submitBtn.textContent = "Memproses...";
    $("auth-feedback").classList.add("hidden");

    try {
      if (state.isRegister) {
        const { data, error } = await supabase.auth.signUp({
          email,
          password,
          options: { data: { full_name: fullName } },
        });
        if (error) throw error;
        if (!data.session) {
          showAuthFeedback(
            `Pendaftaran berhasil! Cek email ${email} untuk konfirmasi, lalu masuk.`,
            true
          );
          setAuthMode(false);
        }
      } else {
        const { error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
      }
    } catch (err) {
      showAuthFeedback(authErrorMessage(err));
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = state.isRegister ? "Daftar Akun Baru" : "Masuk";
    }
  });

  // Navigation tabs
  function switchTab(tabName) {
    document.querySelectorAll(".nav-item").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === tabName);
    });
    $("tab-dashboard").classList.toggle("hidden", tabName !== "dashboard");
    $("tab-history").classList.toggle("hidden", tabName !== "history");
    $("tab-profile").classList.toggle("hidden", tabName !== "profile");

    const titles = {
      dashboard: ["Beranda", "Ringkasan absensi harian & pemindaian wajah"],
      history: ["Riwayat Absensi", "Seluruh catatan masuk & pulang dari Supabase"],
      profile: ["Profil & Shift", "Atur biometrik wajah, NIP, departemen, dan jam kerja"],
    };
    $("page-title").textContent = titles[tabName][0];
    $("page-subtitle").textContent = titles[tabName][1];
  }

  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });
  $("btn-see-all").addEventListener("click", () => switchTab("history"));

  // Filter chips
  document.querySelectorAll(".chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      document.querySelectorAll(".chip").forEach((c) => c.classList.remove("active"));
      chip.classList.add("active");
      state.filter = chip.dataset.filter;
      renderHistory();
    });
  });

  // Refresh & Logout
  $("btn-refresh").addEventListener("click", () => loadAllData(true));
  $("btn-logout").addEventListener("click", async () => {
    if (supabase) await supabase.auth.signOut();
  });

  // Data loading from Supabase
  async function ensureProfile(user) {
    const { data, error } = await supabase
      .from("employee_profiles")
      .select("*")
      .eq("user_id", user.id)
      .maybeSingle();
    if (error) throw error;
    if (data) return data;

    const fallbackName =
      user.user_metadata?.full_name || (user.email || "Karyawan").split("@")[0];
    const { data: created, error: insErr } = await supabase
      .from("employee_profiles")
      .upsert({
        user_id: user.id,
        full_name: String(fallbackName).slice(0, 80),
        email: (user.email || "").slice(0, 120),
        face_enrolled: false,
        face_descriptor: [],
      })
      .select("*")
      .single();
    if (insErr) throw insErr;
    return created;
  }

  async function loadAllData(notify = false) {
    if (!supabase || !state.session?.user) return;
    try {
      const user = state.session.user;
      const [profile, recRes] = await Promise.all([
        ensureProfile(user),
        supabase
          .from("attendance_records")
          .select("*")
          .eq("user_id", user.id)
          .order("date_key", { ascending: false }),
      ]);
      if (recRes.error) throw recRes.error;
      state.profile = profile;
      state.records = recRes.data || [];
      renderAll();
      if (notify) showToast("Data berhasil disinkronkan dari Supabase.", "success");
    } catch (err) {
      showToast(err?.message || "Gagal memuat data Supabase.", "error");
    }
  }

  function renderAll() {
    const p = state.profile;
    const uid = state.session?.user?.id;
    const name = p?.full_name || "Karyawan";
    const email = p?.email || state.session?.user?.email || "";

    $("sidebar-name").textContent = name;
    $("sidebar-email").textContent = email;
    renderAvatar($("sidebar-avatar"), uid, name);

    $("profile-display-name").textContent = name;
    $("profile-display-email").textContent = email;
    renderAvatar($("profile-avatar"), uid, name);
    $("face-status-text").textContent = p?.face_enrolled
      ? "Biometrik wajah aktif dan tersinkronisasi."
      : "Wajah belum terdaftar. Daftar wajah terlebih dahulu sebelum absensi.";
    $("btn-profile-enroll").textContent = p?.face_enrolled
      ? "Perbarui Pemindaian Wajah"
      : "Daftar Wajah Sekarang";

    $("prof-name").value = name;
    $("prof-code").value = p?.employee_code || "";
    $("prof-dept").value = p?.department || "";
    $("prof-shift-start").value = `${pad2(p?.shift_start_hour ?? 8)}:${pad2(p?.shift_start_minute ?? 0)}`;
    $("prof-shift-end").value = `${pad2(p?.shift_end_hour ?? 17)}:${pad2(p?.shift_end_minute ?? 0)}`;

    $("hero-shift").textContent = `Shift ${pad2(p?.shift_start_hour ?? 8)}:${pad2(p?.shift_start_minute ?? 0)} - ${pad2(p?.shift_end_hour ?? 17)}:${pad2(p?.shift_end_minute ?? 0)}`;

    const key = todayKey();
    const todayRec = state.records.find((r) => r.date_key === key);

    $("today-checkin").textContent = todayRec ? formatTimeIso(todayRec.check_in_at) : "--:--";
    $("today-checkin-cap").textContent = !todayRec
      ? "Belum tercatat"
      : todayRec.late_minutes > 0
        ? `Telat ${todayRec.late_minutes} mnt`
        : "Tepat waktu";

    const completed = todayRec?.status === "COMPLETED";
    $("today-checkout").textContent = completed ? formatTimeIso(todayRec.check_out_at) : "--:--";
    $("today-checkout-cap").textContent = completed
      ? formatDuration(todayRec.work_duration_minutes)
      : "Belum tercatat";

    const heroStatus = $("hero-status");
    const smart = $("smart-action-area");

    if (!p?.face_enrolled) {
      heroStatus.innerHTML = `<span class="dot" style="background:#fbbf24"></span>Wajah Belum Terdaftar`;
      smart.innerHTML = `
        <div>
          <strong>Langkah Pertama: Daftar Wajah</strong>
          <p class="muted small">Ambil 3 sampel wajah dari webcam untuk mengaktifkan absensi masuk &amp; pulang.</p>
        </div>
        <button id="smart-cta" class="btn btn-primary" type="button">Daftar Wajah Sekarang</button>
      `;
      $("smart-cta").addEventListener("click", () => openScanner("ENROLL"));
    } else if (!todayRec) {
      heroStatus.innerHTML = `<span class="dot" style="background:#60a5fa"></span>Siap Absen Masuk`;
      smart.innerHTML = `
        <div>
          <strong>Siap Memulai Hari Kerja</strong>
          <p class="muted small">Verifikasi wajah dengan webcam untuk mencatat jam masuk dari server Supabase.</p>
        </div>
        <button id="smart-cta" class="btn btn-emerald" type="button">Absen Masuk (Kamera Wajah)</button>
      `;
      $("smart-cta").addEventListener("click", () => openScanner("CHECK_IN"));
    } else if (!completed) {
      heroStatus.innerHTML = `<span class="dot"></span>Sudah Masuk • Aktif`;
      smart.innerHTML = `
        <div>
          <strong>Selesaikan Hari Kerja</strong>
          <p class="muted small">Masuk pukul ${formatTimeIso(todayRec.check_in_at)}. Lakukan verifikasi wajah untuk absen pulang.</p>
        </div>
        <button id="smart-cta" class="btn btn-amber" type="button">Absen Pulang (Kamera Wajah)</button>
      `;
      $("smart-cta").addEventListener("click", () => openScanner("CHECK_OUT"));
    } else {
      heroStatus.innerHTML = `<span class="dot"></span>Absensi Hari Ini Selesai`;
      smart.innerHTML = `
        <div>
          <strong>Absensi Lengkap &amp; Terkunci Permanen</strong>
          <p class="muted small">Total durasi kerja hari ini: ${formatDuration(todayRec.work_duration_minutes)}.</p>
        </div>
        <span class="badge badge-emerald">Tersinkronisasi</span>
      `;
    }

    // Monthly summary (strictly real records)
    const monthPrefix = key.slice(0, 7);
    const monthly = state.records.filter((r) => (r.date_key || "").startsWith(monthPrefix));
    const totalMins = monthly.reduce((acc, r) => acc + (Number(r.work_duration_minutes) || 0), 0);
    $("stat-present").textContent = `${monthly.length} hr`;
    $("stat-ontime").textContent = `${monthly.filter((r) => (r.late_minutes || 0) === 0).length} hr`;
    $("stat-hours").textContent = `${Math.floor(totalMins / 60)}j ${totalMins % 60}m`;

    // Recent list
    const recentEl = $("recent-list");
    if (state.records.length === 0) {
      recentEl.innerHTML = `<div class="panel-card muted" style="text-align:center">Belum ada catatan absensi. Semua waktu masuk &amp; pulang asli Anda akan muncul di sini.</div>`;
    } else {
      recentEl.innerHTML = state.records
        .slice(0, 3)
        .map(
          (r) => `
          <div class="record-card">
            <div>
              <strong>${formatDateKey(r.date_key)}</strong>
              <div class="small muted">Masuk ${formatTimeIso(r.check_in_at)} • Pulang ${r.status === "COMPLETED" ? formatTimeIso(r.check_out_at) : "--:--"}</div>
            </div>
            <div style="display:flex;gap:8px;align-items:center">
              ${r.late_minutes > 0 ? `<span class="badge badge-crimson">Telat ${r.late_minutes} mnt</span>` : `<span class="badge badge-emerald">Tepat Waktu</span>`}
              <span class="badge ${r.status === "COMPLETED" ? "badge-emerald" : "badge-amber"}">${r.status === "COMPLETED" ? formatDuration(r.work_duration_minutes) : "Belum Pulang"}</span>
            </div>
          </div>`
        )
        .join("");
    }

    renderHistory();
  }

  function renderHistory() {
    const filtered = state.records.filter((r) => {
      if (state.filter === "COMPLETED") return r.status === "COMPLETED";
      if (state.filter === "CHECKED_IN") return r.status === "CHECKED_IN";
      if (state.filter === "LATE") return (r.late_minutes || 0) > 0;
      return true;
    });

    const tbody = $("history-tbody");
    const empty = $("history-empty");
    if (filtered.length === 0) {
      tbody.innerHTML = "";
      empty.classList.remove("hidden");
      return;
    }
    empty.classList.add("hidden");
    tbody.innerHTML = filtered
      .map((r) => {
        const notes = [
          r.check_in_note ? `Masuk: ${r.check_in_note}` : "",
          r.check_out_note ? `Pulang: ${r.check_out_note}` : "",
        ]
          .filter(Boolean)
          .join(" | ");
        const conf =
          r.status === "COMPLETED"
            ? `${Math.round(r.check_in_confidence)}% / ${Math.round(r.check_out_confidence || 0)}%`
            : `${Math.round(r.check_in_confidence)}%`;
        return `
          <tr>
            <td><strong>${formatDateKey(r.date_key)}</strong></td>
            <td class="mono">${formatTimeIso(r.check_in_at)}</td>
            <td class="mono">${r.status === "COMPLETED" ? formatTimeIso(r.check_out_at) : "--:--"}</td>
            <td class="mono">${conf}</td>
            <td>${r.status === "COMPLETED" ? formatDuration(r.work_duration_minutes) : "-"}</td>
            <td>
              <span class="badge ${r.status === "COMPLETED" ? "badge-emerald" : "badge-amber"}">
                ${r.status === "COMPLETED" ? "Selesai" : "Belum Pulang"}
              </span>
            </td>
            <td class="small muted">${escapeHtml(notes || "-")}</td>
          </tr>
        `;
      })
      .join("");
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    })[ch]);
  }

  // Export CSV
  $("btn-export-csv").addEventListener("click", () => {
    if (state.records.length === 0) {
      showToast("Belum ada data absensi untuk diekspor.", "error");
      return;
    }
    const headers = [
      "Tanggal",
      "Nama",
      "Status",
      "Jam Masuk",
      "Kecocokan Masuk (%)",
      "Telat (Menit)",
      "Jam Pulang",
      "Kecocokan Pulang (%)",
      "Durasi (Menit)",
      "Catatan Masuk",
      "Catatan Pulang",
    ];
    const rows = state.records.map((r) => [
      r.date_key,
      r.employee_name,
      r.status,
      formatTimeIso(r.check_in_at),
      r.check_in_confidence ?? "",
      r.late_minutes ?? 0,
      r.status === "COMPLETED" ? formatTimeIso(r.check_out_at) : "",
      r.check_out_confidence ?? "",
      r.work_duration_minutes ?? 0,
      `"${String(r.check_in_note || "").replace(/"/g, '""')}"`,
      `"${String(r.check_out_note || "").replace(/"/g, '""')}"`,
    ]);
    const csv = [headers.join(","), ...rows.map((r) => r.join(","))].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `hadirface-absensi-${todayKey()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast("File CSV berhasil diunduh.", "success");
  });

  // Profile form save
  $("btn-profile-enroll").addEventListener("click", () => openScanner("ENROLL"));
  $("profile-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const uid = state.session?.user?.id;
    if (!uid) return;
    const [sh, sm] = ($("prof-shift-start").value || "08:00").split(":").map(Number);
    const [eh, em] = ($("prof-shift-end").value || "17:00").split(":").map(Number);
    const fullName = $("prof-name").value.trim();
    if (!fullName) {
      showToast("Nama lengkap wajib diisi.", "error");
      return;
    }
    $("btn-save-profile").disabled = true;
    try {
      const { data, error } = await supabase
        .from("employee_profiles")
        .update({
          full_name: fullName.slice(0, 80),
          employee_code: $("prof-code").value.trim().slice(0, 32),
          department: $("prof-dept").value.trim().slice(0, 60),
          shift_start_hour: sh,
          shift_start_minute: sm,
          shift_end_hour: eh,
          shift_end_minute: em,
        })
        .eq("user_id", uid)
        .select("*")
        .single();
      if (error) throw error;
      state.profile = data;
      renderAll();
      showToast("Profil & jam kerja berhasil disimpan ke Supabase.", "success");
    } catch (err) {
      showToast(err?.message || "Gagal menyimpan profil.", "error");
    } finally {
      $("btn-save-profile").disabled = false;
    }
  });

  // =========================================================================
  // WEBCAM FACE DESCRIPTOR & MATCHING ENGINE (256-dim zero-mean luminance)
  // =========================================================================
  function extractFaceDescriptorFromVideo(video) {
    const w = video.videoWidth;
    const h = video.videoHeight;
    if (!w || !h) return { ok: false, reason: "Menunggu frame kamera..." };

    const cropW = Math.floor(w * 0.44);
    const cropH = Math.floor(h * 0.62);
    const cropX = Math.floor((w - cropW) / 2);
    const cropY = Math.floor((h - cropH) / 2);

    const canvas = $("capture-canvas");
    canvas.width = GRID_SIZE;
    canvas.height = GRID_SIZE;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    // Mirror horizontally to match preview
    ctx.save();
    ctx.scale(-1, 1);
    ctx.drawImage(video, cropX, cropY, cropW, cropH, -GRID_SIZE, 0, GRID_SIZE, GRID_SIZE);
    ctx.restore();

    const img = ctx.getImageData(0, 0, GRID_SIZE, GRID_SIZE).data;
    const raw = new Array(LUM_DIM);
    let sum = 0;
    for (let i = 0; i < LUM_DIM; i++) {
      const r = img[i * 4];
      const g = img[i * 4 + 1];
      const b = img[i * 4 + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      raw[i] = lum;
      sum += lum;
    }
    const mean = sum / LUM_DIM;
    if (mean < 32) {
      return { ok: false, reason: "Pencahayaan terlalu gelap, tambah cahaya." };
    }

    let normSq = 0;
    for (let i = 0; i < LUM_DIM; i++) {
      raw[i] -= mean;
      normSq += raw[i] * raw[i];
    }
    const norm = Math.sqrt(normSq);
    if (norm < 120) {
      return { ok: false, reason: "Kontras wajah rendah, hadap lurus ke kamera." };
    }

    const vector = raw.map((v) => Math.round((v / norm) * 10000) / 10000);

    // Optional thumbnail capture
    const thumbCanvas = document.createElement("canvas");
    thumbCanvas.width = 200;
    thumbCanvas.height = 200;
    const tCtx = thumbCanvas.getContext("2d");
    tCtx.save();
    tCtx.scale(-1, 1);
    tCtx.drawImage(video, cropX, cropY, cropW, cropH, -200, 0, 200, 200);
    tCtx.restore();
    return { ok: true, vector, thumbDataUrl: thumbCanvas.toDataURL("image/jpeg", 0.82) };
  }

  function averageVectors(samples) {
    const dim = samples[0].length;
    const avg = new Array(dim).fill(0);
    for (const s of samples) {
      for (let i = 0; i < dim; i++) avg[i] += s[i];
    }
    let normSq = 0;
    for (let i = 0; i < dim; i++) {
      avg[i] /= samples.length;
      normSq += avg[i] * avg[i];
    }
    const norm = Math.sqrt(normSq) || 1;
    return avg.map((v) => Math.round((v / norm) * 10000) / 10000);
  }

  function cosineSimilarityPercent(enrolled, candidate) {
    if (!Array.isArray(enrolled) || enrolled.length < LUM_DIM || candidate.length < LUM_DIM) {
      return 0;
    }
    let dot = 0;
    let na = 0;
    let nb = 0;
    for (let i = 0; i < LUM_DIM; i++) {
      const a = Number(enrolled[i]) || 0;
      const b = Number(candidate[i]) || 0;
      dot += a * b;
      na += a * a;
      nb += b * b;
    }
    if (na < 1e-6 || nb < 1e-6) return 0;
    const cos = Math.max(0, Math.min(1, dot / (Math.sqrt(na) * Math.sqrt(nb))));
    return Math.round(cos * 1000) / 10;
  }

  function resetScannerState() {
    state.samples = [];
    state.matchStreak = 0;
    state.mismatchStreak = 0;
    state.readyDescriptor = null;
    state.readyConfidence = 0;
    state.readyThumbDataUrl = null;
    state.scanDone = false;

    $("oval-guide").className = "oval-guide";
    $("scan-beam").classList.remove("hidden");
    $("meter-bar").style.width = "0%";
    $("meter-value").textContent = "0%";
    $("scanner-note").value = "";
    const confirmBtn = $("btn-confirm-scan");
    confirmBtn.disabled = true;
    confirmBtn.textContent = "Menunggu Verifikasi...";
  }

  async function openScanner(mode) {
    state.scannerMode = mode;
    const titles = {
      ENROLL: "Daftar Wajah Biometrik",
      CHECK_IN: "Verifikasi Absen Masuk",
      CHECK_OUT: "Verifikasi Absen Pulang",
    };
    $("scanner-title").textContent = titles[mode];
    $("meter-label").textContent = mode === "ENROLL" ? "Pengambilan Sampel (3 frame)" : "Skor Kecocokan Wajah";
    $("scanner-note-wrap").classList.toggle("hidden", mode === "ENROLL");
    $("scanner-status-pill").textContent = "Menyalakan kamera...";
    resetScannerState();
    $("scanner-modal").classList.remove("hidden");

    try {
      state.stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });
      const video = $("scanner-video");
      video.srcObject = state.stream;
      await video.play();
      $("scanner-status-pill").textContent = "Posisikan wajah di tengah bingkai oval";
      startScanLoop();
    } catch (err) {
      $("scanner-status-pill").textContent = "Izin kamera ditolak atau kamera tidak tersedia.";
      $("oval-guide").className = "oval-guide error";
      showToast("Aktifkan izin kamera browser untuk menggunakan absensi wajah.", "error");
    }
  }

  function startScanLoop() {
    clearInterval(state.scanTimer);
    const video = $("scanner-video");
    const faceDetector =
      "FaceDetector" in window ? new window.FaceDetector({ maxDetectedFaces: 2, fastMode: true }) : null;

    state.scanTimer = setInterval(async () => {
      if (state.scanDone || !state.stream) return;

      if (faceDetector) {
        try {
          const faces = await faceDetector.detect(video);
          if (faces.length === 0) {
            state.matchStreak = 0;
            $("oval-guide").className = "oval-guide";
            $("scanner-status-pill").textContent = "Arahkan wajah ke dalam bingkai oval";
            return;
          }
          if (faces.length > 1) {
            state.matchStreak = 0;
            $("oval-guide").className = "oval-guide error";
            $("scanner-status-pill").textContent = "Pastikan hanya satu wajah di kamera";
            return;
          }
        } catch {
          // Fallback silently to canvas frame quality check
        }
      }

      const extracted = extractFaceDescriptorFromVideo(video);
      if (!extracted.ok) {
        $("oval-guide").className = "oval-guide";
        $("scanner-status-pill").textContent = extracted.reason;
        return;
      }

      if (state.scannerMode === "ENROLL") {
        state.samples.push(extracted.vector);
        state.readyThumbDataUrl = extracted.thumbDataUrl;
        const count = state.samples.length;
        const pct = Math.round((count / REQUIRED_ENROLL_SAMPLES) * 100);
        $("meter-bar").style.width = `${pct}%`;
        $("meter-value").textContent = `${count}/${REQUIRED_ENROLL_SAMPLES}`;
        $("oval-guide").className = "oval-guide ready";
        $("scanner-status-pill").textContent =
          count < REQUIRED_ENROLL_SAMPLES
            ? `Bagus! Tahan posisi (${count}/${REQUIRED_ENROLL_SAMPLES})`
            : "Sampel wajah lengkap!";

        if (count >= REQUIRED_ENROLL_SAMPLES) {
          state.scanDone = true;
          state.readyDescriptor = averageVectors(state.samples);
          $("oval-guide").className = "oval-guide success";
          $("scan-beam").classList.add("hidden");
          const btn = $("btn-confirm-scan");
          btn.disabled = false;
          btn.textContent = "Simpan Profil Wajah";
        }
      } else {
        const score = cosineSimilarityPercent(state.profile?.face_descriptor || [], extracted.vector);
        $("meter-bar").style.width = `${Math.min(100, score)}%`;
        $("meter-value").textContent = `${score}%`;

        if (score >= MATCH_THRESHOLD) {
          state.matchStreak += 1;
          state.mismatchStreak = 0;
          $("oval-guide").className = "oval-guide ready";
          $("scanner-status-pill").textContent = `Wajah cocok (${score}%) • Tahan sebentar`;
          if (state.matchStreak >= REQUIRED_MATCH_FRAMES) {
            state.scanDone = true;
            state.readyConfidence = score;
            $("oval-guide").className = "oval-guide success";
            $("scan-beam").classList.add("hidden");
            $("scanner-status-pill").textContent = `Wajah terverifikasi (${score}%)`;
            const btn = $("btn-confirm-scan");
            btn.disabled = false;
            btn.textContent =
              state.scannerMode === "CHECK_IN"
                ? "Konfirmasi Absen Masuk"
                : "Konfirmasi Absen Pulang";
          }
        } else {
          state.matchStreak = 0;
          state.mismatchStreak += 1;
          $("scanner-status-pill").textContent = `Memverifikasi wajah (${score}%)...`;
          if (state.mismatchStreak >= 6) {
            state.scanDone = true;
            $("oval-guide").className = "oval-guide error";
            $("scan-beam").classList.add("hidden");
            $("scanner-status-pill").textContent = "Wajah tidak cocok. Klik Pindai Ulang.";
          }
        }
      }
    }, 450);
  }

  function closeScanner() {
    clearInterval(state.scanTimer);
    state.scanTimer = null;
    if (state.stream) {
      state.stream.getTracks().forEach((t) => t.stop());
      state.stream = null;
    }
    $("scanner-video").srcObject = null;
    $("scanner-modal").classList.add("hidden");
  }

  $("btn-close-scanner").addEventListener("click", closeScanner);
  $("btn-retry-scan").addEventListener("click", () => {
    resetScannerState();
    startScanLoop();
  });

  $("btn-confirm-scan").addEventListener("click", async () => {
    const uid = state.session?.user?.id;
    if (!uid || !supabase) return;
    const btn = $("btn-confirm-scan");
    btn.disabled = true;
    btn.textContent = "Menyimpan...";

    try {
      if (state.scannerMode === "ENROLL") {
        const { data, error } = await supabase
          .from("employee_profiles")
          .update({
            face_enrolled: true,
            face_descriptor: state.readyDescriptor,
            face_descriptor_version: 1,
          })
          .eq("user_id", uid)
          .select("*")
          .single();
        if (error) throw error;
        if (state.readyThumbDataUrl) {
          localStorage.setItem(avatarKey(uid), state.readyThumbDataUrl);
        }
        state.profile = data;
        showToast("Wajah berhasil didaftarkan ke Supabase!", "success");
      } else if (state.scannerMode === "CHECK_IN") {
        const location = await getAttendanceLocation();
        const lateMinutes = computeLateMinutes(
          state.profile?.shift_start_hour ?? 8,
          state.profile?.shift_start_minute ?? 0
        );
        const { data, error } = await supabase
          .from("attendance_records")
          .insert({
            user_id: uid,
            date_key: todayKey(),
            employee_name: state.profile?.full_name || "Karyawan",
            status: "CHECKED_IN",
            check_in_confidence: state.readyConfidence,
            check_in_note: $("scanner-note").value.trim().slice(0, 160),
            late_minutes: lateMinutes,
            check_in_latitude: location.latitude,
            check_in_longitude: location.longitude,
            check_in_location_accuracy: location.accuracy,
          })
          .select("*")
          .single();
        if (error) throw error;
        state.records = [data, ...state.records.filter((r) => r.date_key !== data.date_key)];
        showToast(`Absen masuk tersinkronisasi (${state.readyConfidence}%).`, "success");
      } else if (state.scannerMode === "CHECK_OUT") {
        const location = await getAttendanceLocation();
        const { data, error } = await supabase
          .from("attendance_records")
          .update({
            status: "COMPLETED",
            check_out_confidence: state.readyConfidence,
            check_out_note: $("scanner-note").value.trim().slice(0, 160),
            check_out_latitude: location.latitude,
            check_out_longitude: location.longitude,
            check_out_location_accuracy: location.accuracy,
          })
          .eq("user_id", uid)
          .eq("date_key", todayKey())
          .eq("status", "CHECKED_IN")
          .select("*")
          .single();
        if (error) throw error;
        state.records = [data, ...state.records.filter((r) => r.date_key !== data.date_key)];
        showToast(
          `Absen pulang tersinkronisasi (${formatDuration(data.work_duration_minutes)}).`,
          "success"
        );
      }

      closeScanner();
      renderAll();
    } catch (err) {
      showToast(err?.message || "Gagal menyimpan ke Supabase.", "error");
      btn.disabled = false;
      btn.textContent = "Coba Simpan Lagi";
    }
  });

  // Auth & Realtime lifecycle bootstrap
  let realtimeChannel = null;

  function subscribeRealtime(userId) {
    if (!supabase || !userId) return;
    unsubscribeRealtime();
    realtimeChannel = supabase
      .channel(`hadirface-sync-${userId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "attendance_records",
          filter: `user_id=eq.${userId}`,
        },
        () => loadAllData(false)
      )
      .subscribe();
  }

  function unsubscribeRealtime() {
    if (supabase && realtimeChannel) {
      supabase.removeChannel(realtimeChannel);
      realtimeChannel = null;
    }
  }

  function handleSession(session) {
    state.session = session;
    const isLoggedIn = Boolean(session?.user);
    if (isLoggedIn && String(session.user.email || "").toLowerCase() === "admin@boaitcm.com") {
      state.session = null;
      supabase.auth.signOut().finally(() => {
        showAuthFeedback("Akun admin khusus digunakan di Dashboard Admin.");
        setAuthMode(false);
      });
      return;
    }
    $("auth-view").classList.toggle("hidden", isLoggedIn);
    $("app-view").classList.toggle("hidden", !isLoggedIn);
    if (isLoggedIn) {
      loadAllData(false);
      subscribeRealtime(session.user.id);
    } else {
      unsubscribeRealtime();
      state.profile = null;
      state.records = [];
      closeScanner();
    }
  }

  if (supabase) {
    supabase.auth.getSession().then(({ data }) => handleSession(data.session));
    supabase.auth.onAuthStateChange((_event, session) => handleSession(session));
  }
})();
