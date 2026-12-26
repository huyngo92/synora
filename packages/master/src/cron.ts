// Cron 5 trường tối giản (phút giờ ngày tháng thứ), giờ Asia/Ho_Chi_Minh.
// Hỗ trợ: *, số, a-b, a,b,c, */n, a-b/n. Không cần thư viện ngoài.

function parseField(f: string, min: number, max: number): Set<number> | null {
  const out = new Set<number>();
  for (const part of f.split(',')) {
    const m = part.match(/^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/);
    if (!m) return null;
    let lo = min, hi = max;
    if (m[1] !== '*') {
      const [a, b] = m[1].split('-').map(Number);
      lo = a; hi = b ?? (m[2] ? max : a);
    }
    const step = m[2] ? Number(m[2]) : 1;
    if (lo < min || hi > max || lo > hi || step < 1) return null;
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out;
}

export interface Cron { min: Set<number>; hour: Set<number>; dom: Set<number>; mon: Set<number>; dow: Set<number>; domStar: boolean; dowStar: boolean }

export function parseCron(expr: string): Cron | null {
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5) return null;
  const min = parseField(f[0], 0, 59), hour = parseField(f[1], 0, 23), dom = parseField(f[2], 1, 31),
    mon = parseField(f[3], 1, 12), dow = parseField(f[4].replace(/\b7\b/g, '0'), 0, 6);
  if (!min || !hour || !dom || !mon || !dow) return null;
  return { min, hour, dom, mon, dow, domStar: f[2] === '*', dowStar: f[4] === '*' };
}

function vnParts(d: Date): { min: number; hour: number; dom: number; mon: number; dow: number } {
  const p = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Ho_Chi_Minh', hour12: false, minute: 'numeric', hour: 'numeric', day: 'numeric', month: 'numeric', weekday: 'short',
  }).formatToParts(d);
  const g = (t: string) => p.find(x => x.type === t)?.value ?? '';
  const dowMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return { min: +g('minute'), hour: +g('hour') % 24, dom: +g('day'), mon: +g('month'), dow: dowMap[g('weekday')] };
}

export function cronMatches(c: Cron, d: Date): boolean {
  const t = vnParts(d);
  if (!c.min.has(t.min) || !c.hour.has(t.hour) || !c.mon.has(t.mon)) return false;
  // Quy ước cron: nếu cả dom và dow đều bị giới hạn → OR
  if (!c.domStar && !c.dowStar) return c.dom.has(t.dom) || c.dow.has(t.dow);
  return c.dom.has(t.dom) && c.dow.has(t.dow);
}
