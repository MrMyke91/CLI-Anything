/* Interpretazione rapida del testo in italiano.
 *   "#lavoro domani alle 9 chiamare Marco"
 *     -> { area: "Lavoro", due: <domani 09:00>, text: "chiamare Marco" }
 * Riconosce: #ambito, oggi, stasera, domani, dopodomani, giorni della
 * settimana, date gg/mm(/aaaa), "tra/fra N minuti|ore|giorni|settimane",
 * orari "alle 15", "alle 15:30", "ore 9.45".
 */
(function (root) {
  const WEEKDAYS = {
    domenica: 0, dom: 0,
    lunedi: 1, "lunedì": 1, lun: 1,
    martedi: 2, "martedì": 2, mar: 2,
    mercoledi: 3, "mercoledì": 3, mer: 3,
    giovedi: 4, "giovedì": 4, gio: 4,
    venerdi: 5, "venerdì": 5, ven: 5,
    sabato: 6, sab: 6,
  };
  const UNITS = {
    minuto: 1, minuti: 1, min: 1,
    ora: 60, ore: 60,
    giorno: 1440, giorni: 1440,
    settimana: 10080, settimane: 10080,
  };
  const DEFAULT_HOUR = 9;

  function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

  function parseQuick(input, now) {
    now = now ? new Date(now) : new Date();
    let text = " " + input + " ";
    let area = null;
    let day = null;      // Date a mezzanotte
    let time = null;     // {h, m}
    let exact = null;    // Date esatta (per "tra N ore")

    const take = (re, fn) => {
      const m = text.match(re);
      if (m) { fn(m); text = text.replace(m[0], " "); return true; }
      return false;
    };
    const midnight = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };

    take(/\s#([\p{L}\p{N}_-]+)/u, (m) => { area = cap(m[1]); });

    take(/\s(?:tra|fra)\s+(\d+|un|una|mezz')\s*(minut[oi]|min|or[ae]|giorn[oi]|settiman[ae])(?=\s)/i, (m) => {
      const n = /^\d+$/.test(m[1]) ? parseInt(m[1], 10) : (m[1].startsWith("mezz") ? 0.5 : 1);
      const mins = n * UNITS[m[2].toLowerCase()];
      exact = new Date(now.getTime() + mins * 60000);
      if (mins >= 1440) { day = midnight(exact); exact = null; }
    });

    take(/\s(dopodomani)(?=\s)/i, () => { day = addDays(midnight(now), 2); }) ||
    take(/\s(domani)(?=\s)/i, () => { day = addDays(midnight(now), 1); }) ||
    take(/\s(stasera)(?=\s)/i, () => { day = midnight(now); time = time || { h: 20, m: 0 }; }) ||
    take(/\s(oggi)(?=\s)/i, () => { day = midnight(now); });

    take(/\s(?:(?:il|entro(?: il)?|per il)\s+)?(\d{1,2})[\/.-](\d{1,2})(?:[\/.-](\d{2,4}))?(?=\s)/, (m) => {
      let y = m[3] ? parseInt(m[3], 10) : now.getFullYear();
      if (y < 100) y += 2000;
      let d = new Date(y, parseInt(m[2], 10) - 1, parseInt(m[1], 10));
      if (!m[3] && d < midnight(now)) d = new Date(y + 1, d.getMonth(), d.getDate());
      day = d;
    });

    if (!day) {
      take(/\s(?:(?:il|la)\s+)?(lunedì|lunedi|martedì|martedi|mercoledì|mercoledi|giovedì|giovedi|venerdì|venerdi|sabato|domenica|lun|mar|mer|gio|ven|sab|dom)(\s+prossim[oa])?(?=\s)/i, (m) => {
        const target = WEEKDAYS[m[1].toLowerCase()];
        let diff = (target - now.getDay() + 7) % 7;
        if (diff === 0 || m[2]) diff = diff === 0 ? 7 : diff;
        day = addDays(midnight(now), diff);
      });
    }

    take(/\s(?:alle|all'|ore|h)\s*(\d{1,2})(?:[:.](\d{2}))?(?=\s)/i, (m) => {
      time = { h: parseInt(m[1], 10), m: m[2] ? parseInt(m[2], 10) : 0 };
    });

    let due = null;
    if (exact) {
      due = exact;
    } else if (day || time) {
      const base = day || midnight(now);
      const t = time || { h: DEFAULT_HOUR, m: 0 };
      due = new Date(base.getFullYear(), base.getMonth(), base.getDate(), t.h, t.m);
      if (!day && due <= now) due = addDays(due, 1); // solo orario gia' passato -> domani
    }

    return { text: text.replace(/\s+/g, " ").trim(), area, due };
  }

  root.parseQuick = parseQuick;
  if (typeof module !== "undefined") module.exports = { parseQuick };
})(typeof window !== "undefined" ? window : globalThis);
