/**
 * Simple sketch pad: draw with finger, pen or mouse (pointer events, pen pressure),
 * undo, clear, and save as a PNG attachment embedded in the note.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Eraser, Undo2 } from 'lucide-react';
import { Dialog } from '../../ui/Dialog';
import { useToast } from '../../ui/Toast';
import { t } from '../../i18n/de';
import { saveCanvasAsAttachment } from './imageProcessing';

interface Stroke {
  color: string;
  width: number;
  points: [number, number, number][];
}

const PAPER = '#ffffff';
// Ink colours are part of the drawing (saved in the PNG), so they do not follow the theme.
const COLORS = [
  { value: '#1f2329', label: 'Schwarz' },
  { value: '#2f5bd3', label: 'Blau' },
  { value: '#c62f3b', label: 'Rot' },
  { value: '#22865f', label: 'Grün' },
  { value: '#e0a100', label: 'Gelb' },
];
const WIDTHS = [
  { value: 2, label: 'Fein' },
  { value: 5, label: 'Mittel' },
  { value: 12, label: 'Dick' },
];
const MAX_PIXELS = 2000;

function drawStroke(ctx: CanvasRenderingContext2D, s: Stroke, scale: number) {
  ctx.strokeStyle = s.color;
  ctx.fillStyle = s.color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const pts = s.points;
  if (pts.length === 1) {
    const [x, y, p] = pts[0]!;
    ctx.beginPath();
    ctx.arc(x, y, (s.width * scale * (0.5 + p)) / 2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1]!;
    const [x1, y1, p] = pts[i]!;
    ctx.lineWidth = s.width * scale * (0.5 + p);
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  }
}

export function SketchDialog({ open, onClose, onSaved }: { open: boolean; onClose: () => void; onSaved: (name: string) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const strokes = useRef<Stroke[]>([]);
  const current = useRef<Stroke | null>(null);
  const scale = useRef(1);
  const [color, setColor] = useState(COLORS[0]!.value);
  const [width, setWidth] = useState(WIDTHS[1]!.value);
  const [erasing, setErasing] = useState(false);
  const [count, setCount] = useState(0);
  const [saving, setSaving] = useState(false);
  const toast = useToast();

  const redraw = () => {
    const c = canvas.current;
    const ctx = c?.getContext('2d');
    if (!c || !ctx) return;
    ctx.fillStyle = PAPER;
    ctx.fillRect(0, 0, c.width, c.height);
    for (const s of strokes.current) drawStroke(ctx, s, scale.current);
  };

  // Size the bitmap to the displayed size × device pixel ratio (capped), once per opening.
  useLayoutEffect(() => {
    if (!open) return;
    strokes.current = [];
    setCount(0);
    const c = canvas.current;
    if (!c) return;
    const rect = c.getBoundingClientRect();
    const cssW = rect.width || 600;
    const cssH = rect.height || 450;
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_PIXELS / Math.max(cssW, cssH));
    c.width = Math.round(cssW * dpr);
    c.height = Math.round(cssH * dpr);
    scale.current = dpr;
    redraw();
  }, [open]);

  useEffect(() => () => { current.current = null; }, []);

  const point = (e: React.PointerEvent<HTMLCanvasElement>): [number, number, number] => {
    const c = e.currentTarget;
    const r = c.getBoundingClientRect();
    const pressure = e.pointerType === 'pen' ? e.pressure || 0.5 : 0.5;
    return [((e.clientX - r.left) / r.width) * c.width, ((e.clientY - r.top) / r.height) * c.height, pressure];
  };

  const onDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* capture is a nicety (keeps drawing when leaving the canvas) */
    }
    current.current = { color: erasing ? PAPER : color, width: erasing ? width * 3 : width, points: [point(e)] };
    const ctx = e.currentTarget.getContext('2d');
    if (ctx) drawStroke(ctx, current.current, scale.current);
  };

  const onMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const s = current.current;
    if (!s) return;
    const ctx = e.currentTarget.getContext('2d');
    const events = typeof e.nativeEvent.getCoalescedEvents === 'function' ? e.nativeEvent.getCoalescedEvents() : [];
    const list = events.length ? events : [e.nativeEvent];
    const before = s.points.length;
    const c = e.currentTarget;
    const r = c.getBoundingClientRect();
    for (const ev of list) s.points.push([((ev.clientX - r.left) / r.width) * c.width, ((ev.clientY - r.top) / r.height) * c.height, ev.pointerType === 'pen' ? ev.pressure || 0.5 : 0.5]);
    if (ctx) drawStroke(ctx, { ...s, points: s.points.slice(Math.max(0, before - 1)) }, scale.current);
  };

  const onUp = () => {
    if (!current.current) return;
    strokes.current.push(current.current);
    current.current = null;
    setCount(strokes.current.length);
  };

  const undo = () => {
    strokes.current.pop();
    setCount(strokes.current.length);
    redraw();
  };
  const clear = () => {
    strokes.current = [];
    setCount(0);
    redraw();
  };

  const save = async () => {
    if (!canvas.current || !strokes.current.length) return;
    setSaving(true);
    try {
      const a = await saveCanvasAsAttachment(canvas.current);
      onSaved(a.id);
      onClose();
    } catch (e) {
      toast(`Skizze konnte nicht gespeichert werden: ${(e as Error).message}`, { kind: 'error' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} title="Skizze" size="wide" fullOnMobile className="sketch-dialog"
      footer={<>
        <button type="button" className="btn" onClick={onClose}>{t.common.cancel}</button>
        <button type="button" className="btn btn-primary" disabled={!count || saving} onClick={save}>Einfügen</button>
      </>}>
      <div className="sketch-tools" role="toolbar" aria-label="Zeichenwerkzeuge">
        <div className="sketch-swatches" role="group" aria-label="Farbe">
          {COLORS.map((c) => (
            <button key={c.value} type="button" className="sketch-swatch" style={{ background: c.value }} aria-label={c.label} aria-pressed={!erasing && color === c.value} onClick={() => { setColor(c.value); setErasing(false); }} />
          ))}
        </div>
        <div className="segmented" role="group" aria-label="Strichstärke">
          {WIDTHS.map((w) => <button key={w.value} type="button" aria-pressed={width === w.value} onClick={() => setWidth(w.value)}>{w.label}</button>)}
        </div>
        <button type="button" className="icon-btn" aria-pressed={erasing} aria-label="Radierer" title="Radierer" onClick={() => setErasing((x) => !x)}><Eraser size={17} /></button>
        <button type="button" className="icon-btn" aria-label="Rückgängig" title="Rückgängig" disabled={!count} onClick={undo}><Undo2 size={17} /></button>
        <button type="button" className="btn btn-sm btn-ghost" disabled={!count} onClick={clear}>Alles löschen</button>
      </div>
      <canvas
        ref={canvas}
        className="sketch-canvas"
        role="img"
        aria-label={count ? `Zeichenfläche mit ${count} ${count === 1 ? 'Strich' : 'Strichen'}` : 'Leere Zeichenfläche – zum Zeichnen mit Finger, Stift oder Maus ziehen'}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onLostPointerCapture={onUp}
      />
    </Dialog>
  );
}
