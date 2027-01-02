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
  let statusOverrides = [];
  let leaveRequests = [];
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
    const [profilesRes, attendanceRes, statusRes, leaveRequestsRes] = await Promise.all([
      supabase.rpc("get_admin_profiles", { target_user: session.user.id }),
      supabase.rpc("get_admin_attendance", { target_user: session.user.id }),
      supabase
        .from("attendance_status_overrides")
        .select("user_id,date_key,status,note"),
      supabase
        .from("leave_requests")
        .select("id,user_id,date_key,status,note,created_at")
        .order("created_at", { ascending: false }),
    ]);
    if (profilesRes.error) throw profilesRes.error;
    if (attendanceRes.error) throw attendanceRes.error;
    const manualStatusUnavailable = statusRes.error?.code === "42P01";
    if (statusRes.error && !manualStatusUnavailable) throw statusRes.error;
    const requestUnavailable = leaveRequestsRes.error?.code === "42P01";
    if (leaveRequestsRes.error && !requestUnavailable) throw leaveRequestsRes.error;

    const allProfiles = profilesRes.data || [];
    profiles = allProfiles.filter((profile) =>
      String(profile.email || "").toLowerCase() !== "admin@boaitcm.com"
    );
    const profileIds = new Set(profiles.map((profile) => profile.user_id));
    attendance = (attendanceRes.data || []).filter((record) => profileIds.has(record.user_id));
    statusOverrides = manualStatusUnavailable
      ? []
      : (statusRes.data || []).filter((item) => profileIds.has(item.user_id));
    leaveRequests = requestUnavailable
      ? []
      : (leaveRequestsRes.data || []).filter((item) => profileIds.has(item.user_id));
    if (manualStatusUnavailable) {
      $("admin-status").textContent =
        "Dashboard aktif • Migrasi status manual belum dijalankan di Supabase";
    }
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
    const overrideMap = new Map(statusOverrides
      .filter((item) => item.date_key === dateKey)
      .map((item) => [item.user_id, item]));

    return activeProfiles().map((profile) => ({
      profile,
      record: recordMap.get(profile.user_id) || null,
      override: overrideMap.get(profile.user_id) || null,
    })).sort((left, right) => compareNames(left.profile, right.profile));
  }

  function renderDashboard() {
    const dateKey = selectedDate();
    const monthKey = monthlyPrefix();
    const employeeStatus = buildEmployeeStatus(dateKey);
    const effectiveStatus = (item) => item.override?.status || (item.record
      ? (item.record.status === "COMPLETED" ? "HADIR" : "HADIR")
      : "TIDAK_HADIR");
    const present = employeeStatus.filter((item) => effectiveStatus(item) === "HADIR");
    const absent = employeeStatus.filter((item) => effectiveStatus(item) === "TIDAK_HADIR");
    const leave = employeeStatus.filter((item) => effectiveStatus(item) === "LIBUR");
    const completed = employeeStatus.filter((item) => item.record?.status === "COMPLETED");
    const monthlyRecords = attendance.filter((record) => record.date_key.startsWith(monthKey));
    const monthlyPresentUsers = new Set(monthlyRecords.map((record) => record.user_id));
    const monthlyLate = monthlyRecords.filter((record) => Number(record.late_minutes || 0) > 0).length;
    const monthlyLeave = statusOverrides.filter((item) =>
      item.date_key.startsWith(monthKey) && item.status === "LIBUR"
    ).length;
    const monthlyAbsent = statusOverrides.filter((item) =>
      item.date_key.startsWith(monthKey) && item.status === "TIDAK_HADIR"
    ).length;

    $("admin-total-users").textContent = String(profiles.length);
    $("admin-total-in").textContent = String(present.length);
    $("admin-total-out").textContent = String(completed.length);
    $("admin-total-absent").textContent = String(absent.length);
    $("admin-total-leave").textContent = String(leave.length);
    $("admin-selected-date").textContent = formatDate(dateKey);
    $("admin-month-summary").textContent =
      `${monthKey} • ${monthlyRecords.length} catatan GPS • ${monthlyLeave} hari libur • ${monthlyAbsent} hari tidak hadir`;
    $("admin-month-present").textContent = String(monthlyPresentUsers.size);
    $("admin-month-absent").textContent = String(monthlyAbsent);
    $("admin-month-late").textContent = String(monthlyLate);
    $("admin-month-records").textContent = String(monthlyRecords.length);
    renderRows(employeeStatus);
    renderMonthly(employeeStatus, monthKey);
    renderLeaveRequests();
    renderProfiles();
  }

  function renderRows(employeeStatus) {
    const query = $("admin-search").value.trim().toLowerCase();
    const statusFilter = $("admin-status-filter").value;
    const filtered = employeeStatus.filter(({ profile, record, override }) => {
      const status = override?.status || (record ? "HADIR" : "TIDAK_HADIR");
      const matchesStatus = statusFilter === "ALL" || status === statusFilter;
      const matchesQuery = !query || `${profile.full_name || ""} ${profile.email || ""} ${profile.employee_code || ""}`
        .toLowerCase().includes(query);
      return matchesStatus && matchesQuery;
    });

    $("admin-attendance-body").innerHTML = filtered.map(({ profile, record, override }) => {
      const effective = override?.status || (record ? "HADIR" : "TIDAK_HADIR");
      const statusLabel = {
        HADIR: record?.status === "COMPLETED" ? "Sudah Pulang" : "Hadir",
        TIDAK_HADIR: "Tidak Masuk",
        LIBUR: "Libur",
      }[effective];
      const statusClass = effective === "HADIR"
        ? (record?.status === "COMPLETED" ? "completed" : "checked-in")
        : effective === "LIBUR" ? "leave" : "absent";
      return `<tr>
        <td><strong>${escapeHtml(profile.full_name || "-")}</strong><small>${escapeHtml(profile.employee_code || "-")}</small></td>
        <td>${escapeHtml(profile.email || "-")}</td>
        <td>${record ? formatTime(record.check_in_at) : "--:--"}</td>
        <td>${record ? formatTime(record.check_out_at) : "--:--"}</td>
        <td>${record ? formatDuration(record.work_duration_minutes) : "-"}</td>
        <td>${record ? (record.late_minutes > 0 ? `${record.late_minutes} menit` : "Tepat waktu") : "-"}</td>
        <td>
          <select class="status-select ${statusClass}" data-status-user="${escapeHtml(profile.user_id)}">
            <option value="HADIR" ${effective === "HADIR" ? "selected" : ""}>Hadir</option>
            <option value="TIDAK_HADIR" ${effective === "TIDAK_HADIR" ? "selected" : ""}>Tidak Hadir</option>
            <option value="LIBUR" ${effective === "LIBUR" ? "selected" : ""}>Libur</option>
          </select>
        </td>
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
      const leaveDays = statusOverrides.filter((item) =>
        item.user_id === profile.user_id &&
        item.date_key.startsWith(monthKey) &&
        item.status === "LIBUR"
      ).length;
      const absentDays = statusOverrides.filter((item) =>
        item.user_id === profile.user_id &&
        item.date_key.startsWith(monthKey) &&
        item.status === "TIDAK_HADIR"
      ).length;
      const manualPresent = statusOverrides.filter((item) =>
        item.user_id === profile.user_id &&
        item.date_key.startsWith(monthKey) &&
        item.status === "HADIR"
      ).length;
      const workingDays = records.length;
      const completed = records.filter((record) => record.status === "COMPLETED").length;
      const late = records.filter((record) => Number(record.late_minutes || 0) > 0).length;
      const minutes = records.reduce((sum, record) => sum + Number(record.work_duration_minutes || 0), 0);
      const attendanceScore = workingDays + manualPresent;
      const summary = absentDays > 0
        ? "Perlu Perhatian"
        : leaveDays > 0
          ? "Ada Hari Libur"
          : "Kehadiran Lengkap";
      return {
        profile,
        workingDays: attendanceScore,
        completed,
        late,
        minutes,
        leaveDays,
        absentDays,
        summary,
      };
    }).sort((left, right) => compareNames(left.profile, right.profile));

    $("admin-monthly-body").innerHTML = rows.map((row) => `<tr>
      <td><strong>${escapeHtml(row.profile.full_name || "-")}</strong><small>${escapeHtml(row.profile.department || "-")}</small></td>
      <td><span class="metric metric-present"><b>${row.workingDays}</b> hari hadir</span></td>
      <td><span class="metric metric-leave"><b>${row.leaveDays}</b> hari libur</span></td>
      <td><span class="metric metric-absent"><b>${row.absentDays}</b> hari tidak hadir</span></td>
      <td><span class="metric metric-punch"><b>${row.completed}</b> hari pulang</span></td>
      <td><span class="metric metric-late"><b>${row.late}</b> kali terlambat</span></td>
      <td><strong>${Math.floor(row.minutes / 60)}j ${row.minutes % 60}m</strong></td>
      <td><span class="status-badge ${row.absentDays > 0 ? "absent" : row.leaveDays > 0 ? "leave" : "completed"}">${row.summary}</span></td>
    </tr>`).join("") || '<tr><td colspan="8" class="empty-row">Tidak ada profil karyawan.</td></tr>';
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

  function renderLeaveRequests() {
    const pending = leaveRequests.filter((request) => request.status === "PENDING");
    const pendingCount = $("admin-pending-leave-count");
    if (pendingCount) pendingCount.textContent = `${pending.length} menunggu`;
    const container = $("admin-leave-request-body");
    container.innerHTML = pending.map((request) => {
      const profile = profiles.find((item) => item.user_id === request.user_id) || {};
      return `<tr>
        <td><strong>${escapeHtml(profile.full_name || "-")}</strong><small>${escapeHtml(profile.email || "-")}</small></td>
        <td>${escapeHtml(formatDate(request.date_key))}</td>
        <td>${escapeHtml(request.note || "-")}</td>
        <td><span class="status-badge leave">Menunggu</span></td>
        <td>
          <button class="btn btn-small" data-leave-action="APPROVED" data-request-id="${escapeHtml(request.id)}">Setujui</button>
          <button class="btn btn-small btn-danger" data-leave-action="REJECTED" data-request-id="${escapeHtml(request.id)}">Tolak</button>
        </td>
      </tr>`;
    }).join("") || '<tr><td colspan="5" class="empty-row">Tidak ada permintaan libur yang menunggu persetujuan.</td></tr>';
  }

  async function decideLeaveRequest(requestId, decision) {
    const request = leaveRequests.find((item) => item.id === requestId);
    if (!request) return;
    if (decision === "APPROVED") {
      const leaveCount = statusOverrides.filter((item) =>
        item.user_id === request.user_id &&
        item.date_key.startsWith(request.date_key.slice(0, 7)) &&
        item.status === "LIBUR" &&
        item.date_key !== request.date_key
      ).length;
      if (leaveCount >= 4) throw new Error("Kuota libur bulanan karyawan sudah maksimal 4 hari.");
      const { error: overrideError } = await supabase
        .from("attendance_status_overrides")
        .upsert({
          user_id: request.user_id,
          date_key: request.date_key,
          status: "LIBUR",
          note: request.note || "",
          set_by: session.user.id,
          updated_at: new Date().toISOString(),
        }, { onConflict: "user_id,date_key" });
      if (overrideError) throw overrideError;
    }
    const { error } = await supabase
      .from("leave_requests")
      .update({ status: decision, decided_by: session.user.id, decided_at: new Date().toISOString() })
      .eq("id", requestId);
    if (error) throw error;
    await loadData();
  }

  async function resetFace(userId) {
    if (!confirm("Reset biometrik wajah karyawan ini?")) return;
    const { error } = await supabase.rpc("admin_reset_face", { target_user: userId });
    if (error) throw error;
    await loadData();
  }

  async function saveEmployeeStatus(userId, status) {
    const dateKey = selectedDate();
    const monthKey = dateKey.slice(0, 7);
    if (status === "LIBUR") {
      const leaveCount = statusOverrides.filter((item) =>
        item.user_id === userId &&
        item.date_key.startsWith(monthKey) &&
        item.status === "LIBUR" &&
        item.date_key !== dateKey
      ).length;
      if (leaveCount >= 4) throw new Error("Kuota libur bulanan maksimal 4 hari sudah tercapai.");
    }
    const { error } = await supabase
      .from("attendance_status_overrides")
      .upsert({
        user_id: userId,
        date_key: dateKey,
        status,
        note: "",
        set_by: session.user.id,
        updated_at: new Date().toISOString(),
      }, { onConflict: "user_id,date_key" });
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
    const leaveCount = statusOverrides.filter((item) =>
      item.date_key.startsWith(monthKey) && item.status === "LIBUR"
    ).length;
    const absentUsers = statusOverrides.filter((item) =>
      item.date_key.startsWith(monthKey) && item.status === "TIDAK_HADIR"
    ).length;
    const lateCount = records.filter((record) => Number(record.late_minutes || 0) > 0).length;

    doc.setFont("helvetica", "bold");
    doc.setFontSize(16);
    doc.text("BOAI TCM HEALTH", 105, 18, { align: "center" });
    doc.setFontSize(12);
    doc.text(`Rekap Absensi Bulanan ${monthKey}`, 105, 26, { align: "center" });
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.text(`Periode: ${monthKey} | Hadir: ${presentUsers} | Libur: ${leaveCount} | Tidak masuk: ${absentUsers} | Terlambat: ${lateCount}`, 14, 36);
    doc.line(14, 40, 196, 40);

    let y = 48;
    doc.setFont("helvetica", "bold");
    doc.text("Nama", 14, y);
    doc.text("Hari", 92, y);
    doc.text("Libur", 112, y);
    doc.text("Tidak", 136, y);
    doc.text("Telat", 158, y);
    doc.text("Status", 178, y);
    y += 6;
    doc.setFont("helvetica", "normal");

    monthRecords.forEach(({ profile, userRecords }) => {
      if (y > 275) {
        doc.addPage();
        y = 18;
      }
      const completed = userRecords.filter((record) => record.status === "COMPLETED").length;
      const late = userRecords.filter((record) => Number(record.late_minutes || 0) > 0).length;
      const leave = statusOverrides.filter((item) =>
        item.user_id === profile.user_id &&
        item.date_key.startsWith(monthKey) &&
        item.status === "LIBUR"
      ).length;
      const absent = statusOverrides.filter((item) =>
        item.user_id === profile.user_id &&
        item.date_key.startsWith(monthKey) &&
        item.status === "TIDAK_HADIR"
      ).length;
      doc.text(String(profile.full_name || "-").slice(0, 36), 14, y);
      doc.text(String(userRecords.length), 92, y);
      doc.text(String(leave), 112, y);
      doc.text(String(absent), 136, y);
      doc.text(String(late), 158, y);
      doc.text(userRecords.length || leave ? "Hadir/Libur" : "Tidak Masuk", 178, y);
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
  $("admin-leave-request-body").addEventListener("click", (event) => {
    const button = event.target.closest("[data-leave-action]");
    if (!button) return;
    decideLeaveRequest(button.dataset.requestId, button.dataset.leaveAction)
      .catch((error) => alert(error.message));
  });
  $("admin-attendance-body").addEventListener("change", (event) => {
    const select = event.target.closest("[data-status-user]");
    if (!select) return;
    saveEmployeeStatus(select.dataset.statusUser, select.value)
      .catch((error) => {
        alert(error.message);
        loadData();
      });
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
