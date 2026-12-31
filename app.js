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

      
