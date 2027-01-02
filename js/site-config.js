/* ============================================================
   IN & OUT PILATES — Site configuration
   ------------------------------------------------------------
   These two values connect the website to Supabase, the free
   service that stores the weekly schedule and handles Euna's
   admin login. You only paste these ONCE (see ADMIN-SETUP.txt).

   It is safe for these two values to be public — the "anon key"
   is designed to be shared, and the database rules only allow a
   logged-in user to make changes.
   ============================================================ */
window.SITE_CONFIG = {
  SUPABASE_URL: "https://xqwyvrdqcivlbdlvrhsx.supabase.co",
  SUPABASE_ANON_KEY: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inhxd3l2cmRxY2l2bGJkbHZyaHN4Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODMyNzEyNDQsImV4cCI6MjA5ODg0NzI0NH0.SzOyGtR4W5ULiFUWeS0Fvrv_5oiXnvrfpPaw3H6fd9U",
  // Optional anti-bot protection (Cloudflare Turnstile). Leave as-is to
  // skip it; paste your free "site key" to turn it on. See ADMIN-SETUP.txt.
  TURNSTILE_SITE_KEY: "PASTE_TURNSTILE_SITE_KEY",
  // Email notifications to Euna (EmailJS). Used by the contact form and
  // sent whenever someone registers, signs the waiver, or requests a spot.
  // These three values are designed to be public. Leave as-is to turn off.
  EMAILJS_PUBLIC_KEY: "tjWEvQYIUyRI4wlAr",
  EMAILJS_SERVICE_ID: "service_arvs03w",
  EMAILJS_TEMPLATE_ID: "template_h8baycc"
};

/* Returns true once the two Supabase values above have been filled in. */
window.SITE_CONFIGURED = function () {
  var c = window.SITE_CONFIG || {};
  return c.SUPABASE_URL && c.SUPABASE_ANON_KEY &&
         c.SUPABASE_URL.indexOf("PASTE_") === -1 &&
         c.SUPABASE_ANON_KEY.indexOf("PASTE_") === -1;
};

/* Returns true once a Turnstile site key has been pasted in. */
window.TURNSTILE_ENABLED = function () {
  var c = window.SITE_CONFIG || {};
  return c.TURNSTILE_SITE_KEY && c.TURNSTILE_SITE_KEY.indexOf("PASTE_") === -1;
};

/* Days used by the schedule editor dropdown and the public sort order. */
window.SCHEDULE_DAYS = ["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"];

/* The schedule shown before anything is saved (and if the site ever
   can't reach Supabase) so the page never looks broken. It is now a
   flexible LIST of classes — Euna can add or remove as many as needed. */
window.SCHEDULE_DEFAULT = {
  note: "Euna updates this schedule each week. Please confirm your spot before attending.",
  classes: [
    { day: "Monday",    time: "9:00 AM",  name: "Silver Powerhouse" },
    { day: "Monday",    time: "11:00 AM", name: "MBB Group" },
    { day: "Monday",    time: "5:00 PM",  name: "The Fab Five Circuit" },
    { day: "Tuesday",   time: "11:00 AM", name: "The Fab Five Circuit" },
    { day: "Tuesday",   time: "6:00 PM",  name: "MBB Group" },
    { day: "Wednesday", time: "9:00 AM",  name: "Silver Powerhouse" },
    { day: "Wednesday", time: "11:00 AM", name: "MBB Group" },
    { day: "Thursday",  time: "11:00 AM", name: "The Fab Five Circuit" },
    { day: "Thursday",  time: "6:00 PM",  name: "MBB Group" },
    { day: "Friday",    time: "9:00 AM",  name: "Silver Powerhouse" },
    { day: "Friday",    time: "11:00 AM", name: "MBB Group" },
    { day: "Saturday",  time: "9:00 AM",  name: "MBB Group" },
    { day: "Saturday",  time: "11:00 AM", name: "The Fab Five Circuit" }
  ]
};

/* The 1:1 availability shown on the Classes page — an intro line plus
   a list of openings Euna can add to or remove. */
window.ONETOONE_DEFAULT = {
  intro: "Private 1:1 and duet sessions are by appointment. Text Euna at (618) 409-4966 to arrange a time that works for you.",
  slots: []
};

/* The pricing shown before anything is saved. Euna can add or remove
   whole plans and individual line items, and pick one "best option"
   that is highlighted on the public Pricing page. */
window.PRICING_DEFAULT = {
  note: "Prices are per person, except duets, which are for two people together. MBB classes are also available online via Zoom.",
  cards: [
    { title: "Group Classes", amount: "From $15", unit: "/class",
      subtitle: "MBB & The Fab Five", featured: false,
      items: [
        { label: "MBB single class", value: "$15" },
        { label: "MBB monthly unlimited, in the studio or online", value: "$120" },
        { label: "The Fab Five single class", value: "$25" },
        { label: "MBB + The Fab Five monthly unlimited", value: "$180" }
      ] },
    { title: "Private Sessions", amount: "From $60", unit: "/session",
      subtitle: "50 minutes with Euna", featured: true,
      items: [
        { label: "5 Machine Circuit 1:1", value: "$85" },
        { label: "5 Machine Circuit 4-pack", value: "$300" },
        { label: "Hybrid 1:1 (MBB + 3 machines)", value: "$70" },
        { label: "Hybrid 4-pack", value: "$250" },
        { label: "Hybrid 1:1: military, students & ages 60+", value: "$60" },
        { label: "Hybrid 4-pack: military, students & ages 60+", value: "$220" },
        { label: "MBB 1:1, in the studio or online", value: "$60" },
        { label: "Duet, for two people", value: "$90" },
        { label: "Duet 4-pack, for two people", value: "$320" }
      ] },
    { title: "Silver Powerhouse", amount: "$8", unit: "/class",
      subtitle: "Chair Pilates for ages 60+. Younger adults welcome, same price.", featured: false,
      items: [
        { label: "Single class", value: "$8" },
        { label: "With SilverSneakers", value: "$5" },
        { label: "Monthly", value: "$70" }
      ] }
  ]
};

/* The gift pass shown on the homepage. Euna can change the product,
   price, details and Square link (or hide it) on admin.html. */
window.GIFTPASS_DEFAULT = {
  show: true,
  heading: "Give the gift of Pilates",
  product: "MBB Group 10-Class Pass",
  price: "$150",
  details: [
    "10 Mat, Ball & Bar group classes",
    "Use all 10 within 40 days",
    "In the studio or online",
    "Share with family & friends"
  ],
  note: "Send it by text or email with your own note. See you on the mat!",
  link: "https://app.squareup.com/gift/MLTE0RNRSJ3QK/order",
  button: "Buy a Gift Pass"
};
