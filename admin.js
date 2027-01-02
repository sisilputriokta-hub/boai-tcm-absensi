(() => {
  "use strict";

  const cfg = window.HADIRFACE_CONFIG || {};
  const supabase = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);
  const $ = (id) => document.getElementById(id);
  const todayJakarta = () => {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Jakarta",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date());
    const value = (type) => parts.find((part) => part.type === type)?.value || "";
    return `${value("year")}-${value("month")}-${value("day")}`;
  };

  let session = null;
  let attendance = [];
  let profiles = [];
  let realtimeChannel = null;

  const formatTime = (iso) => iso
    ? new Intl.DateTimeFormat("id-ID", {
        timeZone: "Asia/Jakarta",
        hour: "2-digit",
        minute: "2-digit",
      }).format(new Date(iso))
    : "--:--";

  const formatDate = (dateKey) => {
    const [year, month, day] = String(dateKey).split("-").map(Number);
    return new Intl.DateTimeFormat("id-ID", {
      timeZone: "Asia/Jakarta",
      weekday: "long",
      day: "2-digit",
      month: "long",
      year: "numeric",
    }).format(new Date(Date.UTC(year, month - 1, day, 12)));
  };

  const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;",
  }[char]));

  const formatDuration = (minutes) => {
    const value = Number(minutes || 0);
    return `${Math.floor(value / 60)}j ${value % 60}m`;
  };

  const compareNames = (left, right) =>
    String(left.full_name || "").localeCompare(String(right.full_name || ""), "id", {
      sensitivity: "base",
      numeric: true,
    });

  const activeProfiles = () => profiles
    .filter((profile) => String(profile.email || "").toLowerCase() !== "admin@boaitcm.com")
    .sort(compareNames);

  async function verifyAdmin() {
    const { data, error } = await supabase.rpc("is_app_admin");
    if (error || data !== true) throw new Error("Akun ini bukan akun admin.");
  }

  async function loadData() {
    await verifyAdmin();
    const [profilesRes, attendanceRes] = await Promise.all([
      supabase.rpc("get_admin_profiles", { target_user: session.user.id }),
      supabase.rpc("get_admin_attendance", { target_user: session.user.id }),
    ]);
    if (profilesRes.error) throw profilesRes.error;
    if (attendanceRes.error) throw attendanceRes.error;

    const allProfiles = profilesRes.data || [];
    profiles = allProfiles.filter((profile) =>
      String(profile.email || "").toLowerCase() !== "admin@boaitcm.com"
    );
    const profileIds = new Set(profiles.map((profile) => profile.user_id));
    attendance = (attendanceRes.data || []).filter((record) => profileIds.has(record.user_id));
    renderDashboard();
  }

  function selectedDate() {
    return $("admin-date").value || todayJakarta();
  }

  function monthlyPrefix() {
    return $("admin-month").value || selectedDate().slice(0, 7);
  }

  function buildEmployeeStatus(dateKey) {
    const profileMap = new Map(profiles.map((profile) => [profile.user_id, profile]));
    const recordMap = new Map(attendance
      .filter((record) => record.date_key === dateKey)
      .map((record) => [record.user_id, record]));

    return activeProfiles().map((profile) => ({
      profile,
      record: recordMap.get(profile.user_id) || null,
    })).sort((left, right) => compareNames(left.profile, right.profile));
  }

  function renderDashboard() {
    const dateKey = selectedDate();
    const monthKey = monthlyPrefix();
    const employeeStatus = buildEmployeeStatus(dateKey);
    const present = employeeStatus.filter((item) => item.record);
    const absent = employeeStatus.filter((item) => !item.record);
    const completed = present.filter((item) => item.record.status === "COMPLETED");
    const monthlyRecords = attendance.filter((record) => record.date_key.startsWith(monthKey));
    const monthlyPresentUsers = new Set(monthlyRecords.map((record) => record.user_id));
    const monthlyLate = monthlyRecords.filter((record) => Number(record.late_minutes || 0) > 0).length;

    $("admin-total-users").textContent = String(profiles.length);
    $("admin-total-in").textContent = String(present.length);
    $("admin-total-out").textContent = String(completed.length);
    $("admin-total-absent").textContent = String(absent.length);
    $("admin-selected-date").textContent = formatDate(dateKey);
    $("admin-month-summary").textContent =
      `${monthKey} • ${monthlyRecords.length} catatan hadir • ${monthlyPresentUsers.size} karyawan hadir`;
    $("admin-month-present").textContent = String(monthlyPresentUsers.size);
    $("admin-month-absent").textContent = String(Math.max(0, profiles.length - monthlyPresentUsers.size));
    $("admin-month-late").textContent = String(monthlyLate);
    $("admin-month-records").textContent = String(monthlyRecords.length);
    renderRows(employeeStatus);
    renderMonthly(employeeStatus, monthKey);
    renderProfiles();
  }

  function renderRows(employeeStatus) {
    const query = $("admin-search").value.trim().toLowerCase();
    const statusFilter = $("admin-status-filter").value;
    const filtered = employeeStatus.filter(({ profile, record }) => {
      const status = record ? (record.status === "COMPLETED" ? "COMPLETED" : "CHECKED_IN") : "ABSENT";
      const matchesStatus = statusFilter === "ALL" || status === statusFilter;
      const matchesQuery = !query || `${profile.full_name || ""} ${profile.email || ""} ${profile.employee_code || ""}`
        .toLowerCase().includes(query);
      return matchesStatus && matchesQuery;
    });

    $("admin-attendance-body").innerHTML = filtered.map(({ profile, record }) => {
      const status = record
        ? (record.status === "COMPLETED" ? "Sudah Pulang" : "Belum Pulang")
        : "Tidak Masuk";
      const statusClass = record
        ? (record.status === "COMPLETED" ? "completed" : "checked-in")
        : "absent";
      return `<tr>
        <td><strong>${escapeHtml(profile.full_name || "-")}</strong><small>${escapeHtml(profile.employee_code || "-")}</small></td>
        <td>${escapeHtml(profile.email || "-")}</td>
        <td>${record ? formatTime(record.check_in_at) : "--:--"}</td>
        <td>${record ? formatTime(record.check_out_at) : "--:--"}</td>
        <td>${record ? formatDuration(record.work_duration_minutes) : "-"}</td>
        <td>${record ? (record.late_minutes > 0 ? `${record.late_minutes} menit` : "Tepat waktu") : "-"}</td>
        <td><span class="status-badge ${statusClass}">${status}</span></td>
      </tr>`;
    }).join("") || '<tr><td colspan="7" class="empty-row">Tidak ada data untuk filter ini.</td></tr>';
  }

  function renderMonthly(employeeStatus, monthKey) {
    const recordsByUser = new Map();
    attendance
      .filter((record) => record.date_key.startsWith(monthKey))
      .forEach((record) => {
        if (!recordsByUser.has(record.user_id)) recordsByUser.set(record.user_id, []);
        recordsByUser.get(record.user_id).push(record);
      });

    const rows = employeeStatus.map(({ profile }) => {
      const records = recordsByUser.get(profile.user_id) || [];
      const workingDays = records.length;
      const completed = records.filter((record) => record.status === "COMPLETED").length;
      const late = records.filter((record) => Number(record.late_minutes || 0) > 0).length;
      const minutes = records.reduce((sum, record) => sum + Number(record.work_duration_minutes || 0), 0);
      return { profile, workingDays, completed, late, minutes };
    }).sort((left, right) => compareNames(left.profile, right.profile));

    $("admin-monthly-body").innerHTML = rows.map((row) => `<tr>
      <td><strong>${escapeHtml(row.profile.full_name || "-")}</strong><small>${escapeHtml(row.profile.department || "-")}</small></td>
      <td>${row.workingDays} hari</td>
      <td>${row.completed} hari</td>
      <td>${row.late} kali</td>
      <td>${Math.floor(row.minutes / 60)}j ${row.minutes % 60}m</td>
      <td><span class="status-badge ${row.workingDays > 0 ? "completed" : "absent"}">${row.workingDays > 0 ? "Ada Kehadiran" : "Belum Hadir"}</span></td>
    </tr>`).join("") || '<tr><td colspan="6" class="empty-row">Tidak ada profil karyawan.</td></tr>';
  }

  function renderProfiles() {
    const query = $("admin-search").value.trim().toLowerCase();
    const rows = activeProfiles().filter((profile) =>
      !query || `${profile.full_name || ""} ${profile.email || ""} ${profile.employee_code || ""}`
        .toLowerCase().includes(query)
    ).sort(compareNames);
    $("admin-profile-body").innerHTML = rows.map((profile) => `<tr>
      <td>${escapeHtml(profile.full_name || "-")}</td>
      <td>${escapeHtml(profile.email || "-")}</td>
      <td>${escapeHtml(profile.employee_code || "-")}</td>
      <td>${escapeHtml(profile.department || "-")}</td>
      <td><span class="status-badge ${profile.face_enrolled ? "completed" : "absent"}">${profile.face_enrolled ? "Terdaftar" : "Belum"}</span></td>
      <td><button class="btn btn-small" data-reset-face="${escapeHtml(profile.user_id)}">${profile.face_enrolled ? "Reset Wajah" : "Belum Ada"}</button></td>
    </tr>`).join("") || '<tr><td colspan="6" class="empty-row">Tidak ada profil karyawan.</td></tr>';
  }

  async function resetFace(userId) {
    if (!confirm("Reset biometrik wajah karyawan ini?")) return;
    const { error } = await supabase.rpc("admin_reset_face", { target_user: userId });
    if (error) throw error;
    await loadData();
  }

  function subscribeRealtime() {
    if (realtimeChannel) supabase.removeChannel(realtimeChannel);
    realtimeChannel = supabase.channel("admin-attendance-live")
      .on("postgres_changes", { event: "*", schema: "public", table: "attendance_records" }, loadData)
      .on("postgres_changes", { event: "*", schema: "public", table: "employee_profiles" }, loadData)
      .subscribe();
  }

  function exportCsv() {
    const dateKey = selectedDate();
    const rows = [["Nama", "Email", "Tanggal", "Datang", "Pulang", "Durasi Menit", "Terlambat Menit", "Status"]];
    const profileMap = new Map(profiles.map((profile) => [profile.user_id, profile]));
    attendance.filter((record) => record.date_key === dateKey).forEach((record) => {
      const profile = profileMap.get(record.user_id) || {};
      rows.push([
        profile.full_name || record.employee_name || "",
        profile.email || "",
        record.date_key,
        record.check_in_at || "",
        record.check_out_at || "",
        record.work_duration_minutes || 0,
        record.late_minutes || 0,
        record.status,
      ]);
    });
    const csv = rows.map((row) => row.map((value) => `"${String(value).replace(/"/g, '""')}"`).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob(["\ufeff", csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `rekap-absensi-${dateKey}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  async function exportPdf() {
    if (!window.jspdf?.jsPDF) throw new Error("Pustaka PDF belum siap. Periksa koneksi internet lalu coba lagi.");
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    const monthKey = monthlyPrefix();
    const records = attendance.filter((record) => record.date_key.startsWith(monthKey));
    const monthRecords = activeProfiles().map((profile) => {
      const userRecords = records.filter((record) => record.user_id === profile.user_id);
      return { profile, userRecords };
    }).sort((left, right) => compareNames(left.profile, right.profile));
    const presentUsers = new Set(records.map((record) => record.user_id)).size;
    const absentUsers = Math.max(0, profiles.length - presentUsers);
    const lateCount = records.filter((record) => Number(record.late_minutes || 0) > 0).length;

    doc.setFont("helvetica", "bold");
    doc.setFontSize(16);
    doc.text("BOAI TCM HEALTH", 105, 18, { align: "center" });
    doc.setFontSize(12);
    doc.text(`Rekap Absensi Bulanan ${monthKey}`, 105, 26, { align: "center" });
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.text(`Periode: ${monthKey} | Hadir: ${presentUsers} | Tidak masuk: ${absentUsers} | Terlambat: ${lateCount}`, 14, 36);
    doc.line(14, 40, 196, 40);

    let y = 48;
    doc.setFont("helvetica", "bold");
    doc.text("Nama", 14, y);
    doc.text("Hari", 92, y);
    doc.text("Pulang", 112, y);
    doc.text("Telat", 136, y);
    doc.text("Status", 158, y);
    y += 6;
    doc.setFont("helvetica", "normal");

    monthRecords.forEach(({ profile, userRecords }) => {
      if (y > 275) {
        doc.addPage();
        y = 18;
      }
      const completed = userRecords.filter((record) => record.status === "COMPLETED").length;
      const late = userRecords.filter((record) => Number(record.late_minutes || 0) > 0).length;
      doc.text(String(profile.full_name || "-").slice(0, 36), 14, y);
      doc.text(String(userRecords.length), 92, y);
      doc.text(String(completed), 112, y);
      doc.text(String(late), 136, y);
      doc.text(userRecords.length ? "Hadir" : "Tidak Masuk", 158, y);
      y += 7;
    });

    doc.setFontSize(8);
    doc.text(`Dicetak: ${new Date().toLocaleString("id-ID", { timeZone: "Asia/Jakarta" })}`, 14, 287);
    doc.save(`rekap-absensi-${monthKey}.pdf`);
  }

  async function showPanel() {
    await loadData();
    $("admin-login").classList.add("hidden");
    $("admin-panel").classList.remove("hidden");
    $("admin-status").textContent = "Akses admin aktif";
    subscribeRealtime();
  }

  $("admin-login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: $("admin-email").value.trim(),
        password: $("admin-password").value,
      });
      if (error) throw error;
      session = data.session;
      await showPanel();
    } catch (error) {
      $("admin-error").textContent = error.message || "Gagal masuk.";
      $("admin-status").textContent = "Akses admin ditolak";
    }
  });

  $("admin-logout").addEventListener("click", async () => {
    if (realtimeChannel) supabase.removeChannel(realtimeChannel);
    await supabase.auth.signOut();
    location.reload();
  });
  $("admin-date").addEventListener("change", renderDashboard);
  $("admin-month").addEventListener("change", renderDashboard);
  $("admin-status-filter").addEventListener("change", renderDashboard);
  $("admin-search").addEventListener("input", renderDashboard);
  $("admin-refresh").addEventListener("click", loadData);
  $("admin-export").addEventListener("click", exportCsv);
  $("admin-export-pdf").addEventListener("click", () =>
    exportPdf().catch((error) => alert(error.message))
  );
  $("admin-profile-body").addEventListener("click", (event) => {
    const button = event.target.closest("[data-reset-face]");
    if (button) resetFace(button.dataset.resetFace).catch((error) => alert(error.message));
  });

  supabase.auth.getSession().then(({ data }) => {
    session = data.session;
    if (session) showPanel().catch((error) => {
      $("admin-status").textContent = error.message;
      $("admin-login").classList.remove("hidden");
      $("admin-panel").classList.add("hidden");
    });
  });
})();
