/**
 * German interface strings. Shared labels and enum names live here so another
 * language can be added by providing the same shape. Page-level prose that is
 * only used once is kept next to its component (see README → Known limitations).
 */
export const de = {
  app: { name: 'Aline', tagline: 'Ein ruhiger, geordneter Ort für deinen Alltag.' },
  nav: { today: 'Heute', tasks: 'Aufgaben', habits: 'Gewohnheiten', finance: 'Finanzen', notes: 'Notizen', insights: 'Einblicke', settings: 'Einstellungen', reminders: 'Erinnerungen', more: 'Mehr' },
  common: {
    save: 'Speichern', cancel: 'Abbrechen', delete: 'Löschen', edit: 'Bearbeiten', close: 'Schließen', create: 'Erstellen', add: 'Hinzufügen', undo: 'Rückgängig',
    rename: 'Umbenennen', archive: 'Archivieren', unarchive: 'Wiederherstellen', duplicate: 'Duplizieren', moveUp: 'Nach oben', moveDown: 'Nach unten', move: 'Verschieben',
    more: 'Weitere Aktionen', search: 'Suchen', none: 'Keine', back: 'Zurück', done: 'Fertig', open: 'Öffnen', confirm: 'Bestätigen', skip: 'Überspringen', today: 'Heute',
    unsaved: 'Noch nicht gespeichert', saved: 'Gespeichert', saveFailed: 'Konnte nicht speichern', name: 'Name', title: 'Titel', description: 'Beschreibung', date: 'Datum', time: 'Uhrzeit',
    notEnoughData: 'Noch nicht genug Daten', archived: 'Archiviert', showArchived: 'Archivierte zeigen', hideArchived: 'Archivierte ausblenden', all: 'Alle', topLevel: 'Oberste Ebene',
    deleted: 'Gelöscht', tags: 'Schlagwörter', noTags: 'Keine Schlagwörter',
  },
  priority: { urgent: 'Dringend', high: 'Hoch', medium: 'Mittel', low: 'Niedrig' },
  habitState: { open: 'Offen', partial: 'In Arbeit', done: 'Geschafft', failed: 'Nicht geschafft', missed: 'Nicht geschafft', skipped: 'Übersprungen', paused: 'Pausiert', unscheduled: 'Nicht geplant', inactive: 'Nicht aktiv', future: 'Zukünftig', none: 'Kein Eintrag', excluded: 'Ausgenommen' },
  trackingType: { binary: 'Erledigt / nicht erledigt', numeric: 'Menge', duration: 'Dauer', target: 'Zielwert' },
  trackingHint: { binary: 'z. B. Meditieren', numeric: 'z. B. 20 Seiten lesen', duration: 'z. B. 60 Minuten lernen', target: 'z. B. 10.000 Schritte' },
  schedule: { daily: 'Jeden Tag', weekdays: 'An bestimmten Wochentagen', everyN: 'Alle N Tage', timesPerWeek: 'N Tage pro Woche', weeklyTarget: 'Wöchentliche Gesamtmenge' },
  freq: { daily: 'Täglich', weekly: 'Wöchentlich', monthly: 'Monatlich', yearly: 'Jährlich' },
  freqUnit: { daily: ['Tag', 'Tage'], weekly: ['Woche', 'Wochen'], monthly: ['Monat', 'Monate'], yearly: ['Jahr', 'Jahre'] },
  fieldType: { text: 'Kurzer Text', multiline: 'Mehrzeiliger Text', number: 'Zahl', currency: 'Betrag', date: 'Datum', datetime: 'Datum & Uhrzeit', checkbox: 'Kontrollkästchen', select: 'Auswahl', multiselect: 'Mehrfachauswahl', url: 'Link (URL)', reference: 'Verweis auf Eintrag' },
  blockType: { paragraph: 'Text', heading: 'Überschrift', bullet: 'Aufzählung', numbered: 'Nummerierte Liste', checklist: 'Checkliste', quote: 'Zitat', divider: 'Trennlinie', code: 'Code', callout: 'Hinweisbox', field: 'Feld', link: 'Verweis', table: 'Tabelle', section: 'Abschnitt' },
  refType: { note: 'Notiz', task: 'Aufgabe', habit: 'Gewohnheit', transaction: 'Buchung' },
  searchType: { task: 'Aufgaben', habit: 'Gewohnheiten', note: 'Notizen', transaction: 'Buchungen', folder: 'Ordner & Gruppen', tag: 'Schlagwörter' },
  txType: { income: 'Einnahme', expense: 'Ausgabe' },
  taskView: { inbox: 'Eingang', today: 'Heute', upcoming: 'Demnächst', completed: 'Erledigt', all: 'Alle offenen' },
  widget: { focus: 'Fokus für heute', habits: 'Gewohnheiten heute', finance: 'Finanzen diesen Monat', upcoming: 'Demnächst', reminders: 'Erinnerungen', suggestions: 'Hinweise' },
  theme: { system: 'Wie System', light: 'Hell', dark: 'Dunkel' },
  accent: { indigo: 'Indigo', teal: 'Petrol', plum: 'Pflaume', slate: 'Schiefer' },
} as const;

export type Strings = typeof de;
export const t = de;
