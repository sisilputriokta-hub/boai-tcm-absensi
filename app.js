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
    radiusMeters: 10,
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
    map: null,
    userMarker: null,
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

  function setLocationStatus(message, inside = null) {
    const label = $("location-status-text");
    const dot = $("location-status-dot");
    if (!label || !dot) return;
    label.textContent = message;
    dot.classList.toggle("is-inside", inside === true);
    dot.classList.toggle("is-outside", inside === false);
  }

  function initializeAttendanceMap() {
    const element = $("attendance-map");
    if (!element || !window.L || state.map) return;
    const office = [ATTENDANCE_LOCATION.latitude, ATTENDANCE_LOCATION.longitude];
    state.map = window.L.map(element, { scrollWheelZoom: false, zoomControl: true }).setView(office, 19);
    window.L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 20,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(state.map);
    window.L.circle(office, {
      radius: ATTENDANCE_LOCATION.radiusMeters,
      color: "#047857",
      weight: 2,
      opacity: 0.9,
      fillColor: "#10b981",
      fillOpacity: 0.2,
    }).addTo(state.map).bindTooltip("Radius absensi 10 meter", { direction: "top" });
    window.L.marker(office).addTo(state.map).bindPopup("<strong>BOAI TCM Health</strong><br>Area absensi 10 meter");
    window.setTimeout(() => state.map?.invalidateSize(), 150);
  }

  async function refreshAttendanceLocation() {
    const button = $("btn-check-location");
    if (button) button.disabled = true;
    setLocationStatus("Mengambil posisi GPS dengan akurasi tinggi…");
    initializeAttendanceMap();
    try {
      const location = await getAttendanceLocation(false);
      const point = [location.latitude, location.longitude];
      if (state.map) {
        if (state.userMarker) state.userMarker.setLatLng(point);
        else state.userMarker = window.L.circleMarker(point, {
          radius: 7, color: "#1d4ed8", weight: 3, fillColor: "#60a5fa", fillOpacity: 1,
        }).addTo(state.map).bindTooltip("Posisi GPS Anda");
        state.map.fitBounds(window.L.latLngBounds(point, [ATTENDANCE_LOCATION.latitude, ATTENDANCE_LOCATION.longitude]).pad(0.8), { maxZoom: 20 });
      }
      const zoneStatus = location.inside ? "Dalam zona absensi" : "Di luar zona absensi";
      setLocationStatus(`Anda berada ${location.distance.toFixed(1)} m dari kantor · akurasi GPS ±${Math.round(location.accuracy)} m · ${zoneStatus}`, location.inside);
    } catch (error) {
      setLocationStatus(error?.message || "Lokasi GPS belum dapat diperiksa.", false);
    } finally {
      if (button) button.disabled = false;
    }
  }

  function getAttendanceLocation(requireWithinRadius = true) {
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
          const accuracy = Number(position.coords.accuracy);
          if (
            !Number.isFinite(current.latitude) || current.latitude < -90 || current.latitude > 90 ||
            !Number.isFinite(current.longitude) || current.longitude < -180 || current.longitude > 180 ||
            !Number.isFinite(accuracy) || accuracy < 0
          ) {
            reject(new Error("Data GPS tidak valid. Aktifkan lokasi perangkat lalu coba lagi."));
            return;
          }
          const distance = distanceMeters(current, ATTENDANCE_LOCATION);
          const inside = distance <= ATTENDANCE_LOCATION.radiusMeters;
          if (requireWithinRadius && !inside) {
            reject(new Error(`Absensi hanya dapat dilakukan dalam radius ${ATTENDANCE_LOCATION.radiusMeters} meter dari Boai TCM Health.`));
            return;
          }
          resolve({ ...current, accuracy, distance, inside });
        },
        () => reject(new Error("Izin lokasi ditolak atau lokasi tidak dapat dibaca. Aktifkan GPS lalu coba lagi.")),
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
      );
    });
  }

  function getJakartaMinutes() {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Jakarta",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(new Date());
    const hour = Number(parts.find((part) => part.type === "hour")?.value || 0);
    const minute = Number(parts.find((part) => part.type === "minute")?.value || 0);
    return hour * 60 + minute;
  }

  function validateOperationalTime(mode) {
    const currentMinutes = getJakartaMinutes();
    if (mode === "CHECK_IN" && (currentMinutes < 7 * 60 || currentMinutes >= 17 * 60)) {
      throw new Error("Absen masuk hanya dapat dilakukan pada jam operasional 07.00-17.00.");
    }
    if (mode === "CHECK_OUT" && currentMinutes < 17 * 60) {
      throw new Error("Absen pulang baru dapat dilakukan mulai pukul 17.00.");
    }
  }

  async function submitAttendance(mode) {
    const uid = state.session?.user?.id;
    if (!uid || !supabase) return;
    validateOperationalTime(mode);

    const location = await getAttendanceLocation();
    const today = todayKey();

    if (mode === "CHECK_IN") {
      const lateMinutes = computeLateMinutes(8, 0);
      const { data, error } = await supabase
        .from("attendance_records")
        .insert({
          user_id: uid,
          date_key: today,
          employee_name: state.profile?.full_name || "Karyawan",
          status: "CHECKED_IN",
          check_in_confidence: 100,
          late_minutes: lateMinutes,
          check_in_latitude: location.latitude,
          check_in_longitude: location.longitude,
          check_in_location_accuracy: location.accuracy,
        })
        .select("*")
        .single();
      if (error) throw error;
      state.records = [data, ...state.records.filter((r) => r.date_key !== data.date_key)];
      showToast("Absen masuk berhasil tersinkronisasi.", "success");
    } else {
      const { data, error } = await supabase
        .from("attendance_records")
        .update({
          status: "COMPLETED",
          check_out_confidence: 100,
          check_out_latitude: location.latitude,
          check_out_longitude: location.longitude,
          check_out_location_accuracy: location.accuracy,
        })
        .eq("user_id", uid)
        .eq("date_key", today)
        .eq("status", "CHECKED_IN")
        .select("*")
        .single();
      if (error) throw error;
      state.records = [data, ...state.records.filter((r) => r.date_key !== data.date_key)];
      showToast(`Absen pulang berhasil tersinkronisasi (${formatDuration(data.work_duration_minutes)}).`, "success");
    }

    renderAll();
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
      profile: ["Profil & Shift", "Atur NIP, departemen, jam kerja, dan permintaan libur"],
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

    async function submitLeaveRequest() {
      const dateKey = $("leave-request-date").value;
      const note = $("leave-request-note").value.trim();
      if (!dateKey) {
        showToast("Pilih tanggal libur terlebih dahulu.", "error");
        return;
      }
      if (dateKey < todayKey()) {
        showToast("Tanggal libur tidak boleh sebelum hari ini.", "error");
        return;
      }
      const monthKey = dateKey.slice(0, 7);
      const [existing, monthRequests] = await Promise.all([
        supabase
          .from("leave_requests")
          .select("id,status")
          .eq("user_id", state.session.user.id)
          .eq("date_key", dateKey)
          .maybeSingle(),
        supabase
          .from("leave_requests")
          .select("id,status")
          .eq("user_id", state.session.user.id)
          .like("date_key", `${monthKey}%`)
          .in("status", ["PENDING", "APPROVED"]),
      ]);
      if (existing.error) throw existing.error;
      if (monthRequests.error) throw monthRequests.error;
      if (existing.data) throw new Error("Permintaan libur untuk tanggal ini sudah ada.");
      if ((monthRequests.data || []).length >= 4) {
        throw new Error("Kuota permintaan libur bulanan maksimal 4 hari.");
      }
      const { error } = await supabase
        .from("leave_requests")
        .insert({
          user_id: state.session.user.id,
          date_key: dateKey,
          status: "PENDING",
          note: note.slice(0, 160),
        });
      if (error) throw error;
      $("leave-request-note").value = "";
      showToast("Permintaan libur dikirim dan menunggu persetujuan admin.", "success");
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
    $("prof-name").value = name;
    $("prof-code").value = p?.employee_code || "";
    $("prof-dept").value = p?.department || "";
    $("prof-shift-start").value = `${pad2(p?.shift_start_hour ?? 7)}:${pad2(p?.shift_start_minute ?? 0)}`;
    $("prof-shift-end").value = `${pad2(p?.shift_end_hour ?? 17)}:${pad2(p?.shift_end_minute ?? 0)}`;

    $("hero-shift").textContent = `Shift ${pad2(p?.shift_start_hour ?? 7)}:${pad2(p?.shift_start_minute ?? 0)} - ${pad2(p?.shift_end_hour ?? 17)}:${pad2(p?.shift_end_minute ?? 0)}`;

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

    if (!todayRec) {
      heroStatus.innerHTML = `<span class="dot" style="background:#60a5fa"></span>Siap Absen Masuk`;
      smart.innerHTML = `
        <div>
          <strong>Siap Memulai Hari Kerja</strong>
          <p class="muted small">Pastikan berada dalam radius 10 meter kantor, lalu catat jam masuk ke Supabase.</p>
        </div>
        <button id="smart-cta" class="btn btn-emerald" type="button">Absen Masuk</button>
      `;
      $("smart-cta").addEventListener("click", () => submitAttendance("CHECK_IN").catch((err) => showToast(err?.message || "Gagal menyimpan absen masuk.", "error")));
    } else if (!completed) {
      heroStatus.innerHTML = `<span class="dot"></span>Sudah Masuk • Aktif`;
      smart.innerHTML = `
        <div>
          <strong>Selesaikan Hari Kerja</strong>
          <p class="muted small">Masuk pukul ${formatTimeIso(todayRec.check_in_at)}. Absen pulang mulai pukul 17.00.</p>
        </div>
        <button id="smart-cta" class="btn btn-amber" type="button">Absen Pulang</button>
      `;
      $("smart-cta").addEventListener("click", () => submitAttendance("CHECK_OUT").catch((err) => showToast(err?.message || "Gagal menyimpan absen pulang.", "error")));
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
    initializeAttendanceMap();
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
  $("btn-check-location")?.addEventListener("click", refreshAttendanceLocation);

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
  $("profile-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const uid = state.session?.user?.id;
    if (!uid) return;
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
          shift_start_hour: 7,
          shift_start_minute: 0,
          shift_end_hour: 17,
          shift_end_minute: 0,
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

  $("leave-request-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = $("btn-submit-leave");
    button.disabled = true;
    try {
      await submitLeaveRequest();
    } catch (error) {
      showToast(error?.message || "Gagal mengirim permintaan libur.", "error");
    } finally {
      button.disabled = false;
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
    }
  }

  if (supabase) {
    supabase.auth.getSession().then(({ data }) => handleSession(data.session));
    supabase.auth.onAuthStateChange((_event, session) => handleSession(session));
  }
})();
