(() => {
  "use strict";
  const cfg = window.HADIRFACE_CONFIG || {};
  const supabase = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);
  const $ = (id) => document.getElementById(id);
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

  async function verifyAdmin() {
    const { data: adminData, error } = await supabase
      .from("app_admins")
      .select("user_id")
      .eq("user_id", session.user.id)
      .maybeSingle();
    if (error || !adminData) throw new Error("Akun ini bukan akun admin.");
  }

  async function loadData() {
    await verifyAdmin();
    const date = $("admin-date").value;
    const [profilesRes, attendanceRes] = await Promise.all([
      supabase.from("employee_profiles").select("user_id,full_name,email,employee_code,department,face_enrolled"),
      supabase.from("attendance_records").select("*").order("date_key", { ascending: false }),
    ]);
    if (profilesRes.error) throw profilesRes.error;
    if (attendanceRes.error) throw attendanceRes.error;
    attendance = attendanceRes.data || [];
    profiles = (profilesRes.data || []).filter((p) => String(p.email || "").toLowerCase() !== "admin@boaitcm.com");
    attendance = attendance.filter((r) => {
      const profile = (profilesRes.data || []).find((p) => p.user_id === r.user_id);
      return String(profile?.email || r.employee_name || "").toLowerCase() !== "admin@boaitcm.com";
    });
    $("admin-total-users").textContent = String(profiles.length);
    const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Jakarta" });
    const todayRows = attendance.filter((r) => r.date_key === today);
    $("admin-total-in").textContent = String(todayRows.length);
    $("admin-total-out").textContent = String(todayRows.filter((r) => r.status === "COMPLETED").length);
    renderRows(date);
    renderProfiles();
  }

  function renderRows(selectedDate = $("admin-date").value) {
    const query = $("admin-search").value.trim().toLowerCase();
    const statusFilter = $("admin-status-filter").value;
    const profileMap = new Map(profiles.map((p) => [p.user_id, p]));
    const rows = attendance.filter((r) => {
      const p = profileMap.get(r.user_id) || {};
      return (!selectedDate || r.date_key === selectedDate)
        && (statusFilter === "ALL" || r.status === statusFilter)
        && (!query || `${p.full_name || ""} ${p.email || ""} ${r.employee_name || ""}`.toLower().includes(query));
    });
    $("admin-attendance-body").innerHTML = rows.map((r) => {
      const p = profileMap.get(r.user_id) || {};
      return `<tr>
        <td>${escapeHtml(p.full_name || r.employee_name || "-")}</td>
        <td>${escapeHtml(p.email || "-")}</td>
        <td>${escapeHtml(r.date_key)}</td>
        <td>${formatTime(r.check_in_at)}</td>
        <td>${formatTime(r.check_out_at)}</td>
        <td>${formatDuration(r.work_duration_minutes)}</td>
        <td>${r.late_minutes ? `${r.late_minutes} menit` : "Tepat waktu"}</td>
        <td>${r.status === "COMPLETED" ? "Sudah Pulang" : "Belum Pulang"}</td>
      </tr>`;
    }).join("") || '<tr><td colspan="8">Tidak ada data absensi.</td></tr>';
  }

  function formatDuration(minutes) {
    const value = Number(minutes || 0);
    return `${Math.floor(value / 60)}j ${value % 60}m`;
  }

  function renderProfiles() {
    const query = $("admin-search").value.trim().toLowerCase();
    const rows = profiles.filter((p) => !query || `${p.full_name || ""} ${p.email || ""}`.toLowerCase().includes(query));
    $("admin-profile-body").innerHTML = rows.map((p) => `<tr>
      <td>${escapeHtml(p.full_name || "-")}</td>
      <td>${escapeHtml(p.email || "-")}</td>
      <td>${escapeHtml(p.employee_code || "-")}</td>
      <td>${escapeHtml(p.department || "-")}</td>
      <td>${p.face_enrolled ? "Terdaftar" : "Belum"}</td>
      <td><button class="btn" data-reset-face="${escapeHtml(p.user_id)}">${p.face_enrolled ? "Reset Wajah" : "Belum Ada"}</button></td>
    </tr>`).join("") || '<tr><td colspan="6">Tidak ada profil karyawan.</td></tr>';
  }

  async function resetFace(userId) {
    const confirmed = confirm("Reset biometrik wajah karyawan ini?");
    if (!confirmed) return;
    const { error } = await supabase
      .from("employee_profiles")
      .update({ face_enrolled: false, face_descriptor: [], face_descriptor_version: 1 })
      .eq("user_id", userId);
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
    const rows = [["Nama", "Email", "Tanggal", "Datang", "Pulang", "Durasi Menit", "Terlambat Menit", "Status"]];
    const profileMap = new Map(profiles.map((p) => [p.user_id, p]));
    attendance.forEach((r) => {
      const p = profileMap.get(r.user_id) || {};
      rows.push([p.full_name || r.employee_name || "", p.email || "", r.date_key, r.check_in_at || "", r.check_out_at || "", r.work_duration_minutes || 0, r.late_minutes || 0, r.status]);
    });
    const csv = rows.map((row) => row.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "absensi-hadirface.csv";
    a.click();
    URL.revokeObjectURL(url);
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;",
    }[c]));
  }

  async function showPanel() {
    await loadData();
    $("admin-login").classList.add("hidden");
    $("admin-panel").classList.remove("hidden");
    $("admin-status").textContent = "Akses admin aktif";
    subscribeRealtime();
  }

  $("admin-login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: $("admin-email").value.trim(),
        password: $("admin-password").value,
      });
      if (error) throw error;
      session = data.session;
      await showPanel();
    } catch (err) {
      $("admin-error").textContent = err.message || "Gagal masuk.";
      $("admin-status").textContent = "Akses admin ditolak";
      $("admin-login").classList.remove("hidden");
      $("admin-panel").classList.add("hidden");
    }
  });

  $("admin-logout").addEventListener("click", async () => {
    if (realtimeChannel) supabase.removeChannel(realtimeChannel);
    await supabase.auth.signOut();
    location.reload();
  });
  $("admin-date").addEventListener("change", loadData);
  $("admin-status-filter").addEventListener("change", () => renderRows());
  $("admin-search").addEventListener("input", () => { renderRows(); renderProfiles(); });
  $("admin-refresh").addEventListener("click", loadData);
  $("admin-export").addEventListener("click", exportCsv);
  $("admin-profile-body").addEventListener("click", (e) => {
    const button = e.target.closest("[data-reset-face]");
    if (button) resetFace(button.dataset.resetFace).catch((err) => alert(err.message));
  });

  supabase.auth.getSession().then(({ data }) => {
    session = data.session;
    if (session) showPanel().catch((err) => {
      $("admin-status").textContent = err.message;
      $("admin-login").classList.remove("hidden");
      $("admin-panel").classList.add("hidden");
    });
  });
})();
