/** Colour labels for notes: dot, swatch picker, a dialog for the list and menu entries for the editor. */
import { Ban, Check } from 'lucide-react';
import type { Note } from '../../db/types';
import { updateNoteMeta } from '../../db/services/notes';
import { NOTE_COLORS, noteColorLabel, type NoteColor } from '../../domain/noteColors';
import { Dialog } from '../../ui/Dialog';
import type { MenuEntry } from '../../ui/Menu';

export function NoteColorDot({ color, className = '' }: { color: NoteColor | undefined; className?: string }) {
  return <span className={`note-dot ${className}`} data-color={color ?? 'none'} aria-hidden />;
}

/** Round swatches as a radio group; `undefined` is "Keine Farbe". */
export function NoteColorSwatches({ value, onChange }: { value: NoteColor | undefined; onChange: (c: NoteColor | undefined) => void }) {
  const options: (NoteColor | undefined)[] = [undefined, ...NOTE_COLORS.map((c) => c.key)];
  return (
    <div className="note-swatches" role="radiogroup" aria-label="Farbe">
      {options.map((c) => (
        <button
          key={c ?? 'none'}
          type="button"
          role="radio"
          aria-checked={value === c}
          aria-label={noteColorLabel(c)}
          title={noteColorLabel(c)}
          className="note-swatch"
          data-color={c ?? 'none'}
          onClick={() => onChange(c)}
        >
          {value === c ? <Check size={16} aria-hidden /> : !c ? <Ban size={16} aria-hidden /> : null}
        </button>
      ))}
    </div>
  );
}

export function NoteColorDialog({ note, onClose }: { note: Pick<Note, 'id' | 'title' | 'color'>; onClose: () => void }) {
  return (
    <Dialog open onClose={onClose} title={`Farbe für „${note.title || 'Ohne Titel'}“`}>
      <NoteColorSwatches value={note.color} onChange={(c) => { void updateNoteMeta(note.id, { color: c }); onClose(); }} />
    </Dialog>
  );
}

/** Menu entries (editor header): one per colour, the current one marked. */
export function noteColorMenu(note: Pick<Note, 'id' | 'color'>): MenuEntry[] {
  return [
    { heading: 'Farbe' },
    ...NOTE_COLORS.map((c) => ({
      label: c.label + (note.color === c.key ? ' ✓' : ''),
      icon: <NoteColorDot color={c.key} />,
      onSelect: () => void updateNoteMeta(note.id, { color: c.key }),
    })),
    { label: 'Keine Farbe', icon: <Ban size={15} />, disabled: !note.color, onSelect: () => void updateNoteMeta(note.id, { color: undefined }) },
  ];
}
