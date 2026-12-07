# To-do

Offene Wünsche für Aline. Erledigtes abhaken (`- [x]`) oder löschen.

## Notizen

- [ ] **Tabellen in Notizen weiter ausbauen**
  - Stand jetzt: Tabellen lassen sich über „/“ oder die Werkzeugleiste einfügen. Mit Tab springt man zwischen den Zellen. Eine Leiste fügt Zeilen und Spalten hinzu oder löscht sie.
  - Fehlt noch: Beim Bearbeiten ist die Tabelle nur Text mit `|`-Strichen. Sie soll als echtes Raster mit Zellen erscheinen, so wie in der Leseansicht, und direkt in den Zellen bearbeitbar sein.
  - Ideen:
    - Spaltenausrichtung (links, mittig, rechts) über ein Menü
    - Zeilen und Spalten verschieben
    - Nach einer Spalte sortieren
    - Gut bedienbar auf dem Handy, also breite Tabellen seitlich scrollen

- [ ] **Tags innerhalb der Notiz**
  - Stand jetzt: Schlagwörter gibt es nur im Feld über der Notiz und damit für die ganze Notiz.
  - Ziel: `#tag` direkt im Text schreiben, so wie in Obsidian.
    - Der Tag wird im Editor und in der Leseansicht hervorgehoben.
    - Ein Klick auf den Tag zeigt alle Notizen und Stellen mit diesem Tag.
    - Beim Tippen von `#` werden vorhandene Tags vorgeschlagen.
    - Tags im Text erscheinen auch beim Filtern in der Notizliste.
  - Achtung: `#` am Zeilenanfang ist eine Überschrift. Ein Tag muss direkt an Text hängen (`#arbeit`), eine Überschrift hat ein Leerzeichen (`# Titel`). Code und Links dürfen nicht als Tag zählen.

## Heute / Aufgaben

- [ ] **Tagesziel wird automatisch zur Aufgabe für heute**
  - Stand jetzt: Unter „Heute im Fokus“ kann man entweder eine Aufgabe wählen oder frei ein Ziel eintippen („Was ist heute das Wichtigste?“). Das getippte Ziel ist nur Text. Es lässt sich nicht abhaken und taucht nicht in den Aufgaben auf.
  - Ziel:
    - Wer ein Tagesziel eintippt, bekommt dafür sofort eine Aufgabe mit Fälligkeit heute. Sie wird automatisch als Hauptaufgabe von „Heute im Fokus“ gesetzt.
    - Abhaken geht an beiden Stellen, unter „Heute“ und in den Aufgaben, und wirkt jeweils auch auf die andere Stelle.
    - Wird das Ziel nicht erreicht, bleibt die Aufgabe offen in den Aufgaben, wie jede andere überfällige Aufgabe.
    - Ändert man den Text des Ziels, ändert sich auch der Titel der Aufgabe. Entfernt man das Ziel, fragt die App, ob die Aufgabe auch gelöscht werden soll.
  - Offene Frage: Was passiert mit Tageszielen, die schon nur als Text gespeichert sind? Vorschlag: Sie bleiben, wie sie sind. Nur neue Ziele werden zu Aufgaben.
