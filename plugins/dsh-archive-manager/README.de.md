<p align="center">
  <img src="assets/branding/dsh-banner-en.webp" alt="DSH Archive Manager" width="100%">
</p>

<div align="center">

  # DSH Archive Manager

  **Sichere Verwaltung archivierter Sitzungen in DeepSeek Harness**

  [简体中文](README.zh-CN.md) · [English](README.en.md) · [日本語](README.ja.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Русский](README.ru.md) · [Português](README.pt.md)

  [Änderungsprotokoll](CHANGELOG.md) · [Apache-2.0](LICENSE)

  [![Lizenz: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)
  [![DSH Web Plugin](https://img.shields.io/badge/DSH%20Web-Plugin-0f766e.svg)](https://github.com/MichengAI/dsh-archive-manager)
  [![DSH kompatibel bis 0.2.3-alpha.4](https://img.shields.io/badge/DSH-up%20to%200.2.3--alpha.4-2563eb.svg)](#installation)
</div>

> **oh-my-dsh** · `@local/dsh-archive-manager` · Fork of [MichengAI/dsh-archive-manager v1.6.0](https://github.com/MichengAI/dsh-archive-manager/tree/c19d51dd420ab7a69b07ad0119cbc731aa6f0614) · [Apache-2.0](LICENSE)

## Funktionsübersicht

Legen Sie inaktive Unterhaltungen ab und holen Sie sie bei Bedarf zurück, um Ihre tägliche Aufgabenliste übersichtlich zu halten.

- **Zwei Zugänge & große Arbeitsbereichsansicht**: Verwalten Sie Sitzungen unter **Einstellungen → Archivierte Sitzungen** oder aktivieren Sie das Symbol in der Hauptseitenleiste für ein zentriertes Vollbild-Panel im Arbeitsbereich.
- **Archivieren & Wiederherstellen**: Archivieren Sie einzelne Chats, ganze Arbeitsbereiche oder projektübergreifende Stapel und stellen Sie Sitzungen direkt wieder her oder setzen sie fort.
- **Volltextsuche & Schnellvorschau**: Durchsuchen Sie Titel und Nachrichtenverlauf gemeinsam, kombinieren Sie Projekt-, Favoriten- und Datumsfilter mit flexibler Sortierung und prüfen Sie den Kontext in Markdown oder hervorgehobenem Klartext ohne Wiederherstellung.
- **Favoriten & Bereinigung inaktiver Chats**: Markieren Sie wichtige Chats mit einem Stern und filtern Sie nach **Nur Favoriten**; finden und archivieren Sie inaktive Sitzungen nach Tagen mit automatischem Schutz für laufende Aufgaben, ausstehende Eingaben und Favoriten sowie sofortigem Rückgängigmachen.
- **Seitenleisten-Aktionen & Verschieben zwischen Arbeitsbereichen**: Rechtsklicken Sie in der Seitenleiste auf Arbeitsbereichs- oder Sitzungszeilen, um zu favorisieren, zu archivieren, reguläre Sitzungen in einen anderen Arbeitsbereich zu verschieben oder Projektordner zu kopieren bzw. zu öffnen.
- **Bereinigung verwaister Subagents & endgültiges Löschen**: Erkennen und entfernen Sie verwaiste Subagents, deren Hauptsitzung extern gelöscht wurde, und bereinigen Sie unerwünschte Sitzungen und Protokolle nach Bestätigung dauerhaft.
- **Mehrsprachig & Reverse-Proxy-fähig**: Unterstützt alle 8 integrierten Sprachen von DeepSeek Harness, folgt dem hellen/dunklen Design und funktioniert hinter Reverse Proxies mit Pfadpräfix.

## Screenshots

### 1. Archiv-Verwaltungspanel

Suchen, favorisieren, voranzeigen, wiederherstellen und bereinigen unter **Einstellungen → Archivierte Sitzungen → Archiviert**:

![Archiviert: gemeinsame Suchfilter, Favoriten und kompakte Zeilen](assets/screenshots/archived-sessions.webp)

Wechseln Sie zu **Nicht archiviert**, um inaktive Sitzungen vorab zu prüfen oder ganze Projekte zu archivieren:

![Nicht archiviert: intelligente Bereinigung und Projektarchivierung](assets/screenshots/unarchived-sessions.webp)

### 2. Hauptarbeitsbereichs-Panel (direkt über die Seitenleiste)

Bei aktiviertem Seitenleisteneintrag öffnet ein Klick auf das linke Navigationssymbol direkt die vollständige Ansicht:

![Hauptarbeitsbereich: direkter Seitenleisteneintrag](assets/screenshots/main-view-panel.webp)

### 3. Kontextmenüs & Verschieben in der Seitenleiste

Rechtsklicken Sie auf eine beliebige Arbeitsbereichs- oder Sitzungszeile in der Seitenleiste für Schnellaktionen und das Verschieben zwischen Projekten:

| Arbeitsbereichs-Aktionen (Ordner kopieren/öffnen) | Sitzung in anderen Arbeitsbereich verschieben |
| :---: | :---: |
| <img src="assets/screenshots/workspace-context-menu.webp" alt="Arbeitsbereichs-Aktionsmenü" width="100%"> | <img src="assets/screenshots/session-move-menu.webp" alt="Sitzung-verschieben-Menü" width="100%"> |

## Installation

Im Stammverzeichnis von oh-my-dsh ausführen. Falls das Originalpaket installiert ist, zuerst entfernen. Beide Versionen registrieren denselben DSH-Eintrag.

```sh
dsh plugin --profile web remove @michengai/dsh-archive-manager
dsh plugin --profile web add "$PWD/plugins/dsh-archive-manager"
```

## Plugin-Konfiguration

Öffnen Sie **Seitenleiste → Plugins → `Archive Manager`**, um Folgendes einzustellen:

- **Einstiegsplatzierung (`entryLocation`)**
  - **Beide (`both`)**: Zeigt das Symbol in der linken Seitenleiste an und behält **Einstellungen → Archivierte Sitzungen**.
  - **Nur Seitenleiste (`sidebar`)**: Zeigt das Symbol nur in der linken Seitenleiste und blendet den Eintrag in den Einstellungen aus.
  - **Nur Einstellungen (`settings`)** (Standard): Bietet den Zugang ausschließlich unter **Einstellungen → Archivierte Sitzungen**.
- **Favoritenstern in der Seitenleiste (`sidebarFavoriteStar`)**
  - **Alle anzeigen (`all`)** (Standard): Zeigt den Stern beim Überfahren mit der Maus und bei favorisierten Sitzungen.
  - **Nur Favoriten (`favorites`)**: Zeigt den Stern dauerhaft nur bei favorisierten Sitzungen; blendet Hover-Sterne bei anderen Zeilen aus.
  - **Vollständig ausblenden (`none`)**: Blendet Sterne in der Seitenleiste aus (Favoriten können weiterhin über das Kontextmenü gesetzt und mit **Nur Favoriten** gefiltert werden).

## Bedienungsanleitung

| Aktion | Anleitung |
| --- | --- |
| **Sitzungen archivieren** | Wählen Sie **Sitzung archivieren** im Kontextmenü der Seitenleiste oder wählen Sie unter **Nicht archiviert** mehrere Sitzungen aus |
| **Arbeitsbereich / Gruppe archivieren** | Wählen Sie **Arbeitsbereich archivieren** im Arbeitsbereichs-Menü oder nutzen Sie **…** an einer Projektgruppe unter **Nicht archiviert** (ignoriert Suchfilter) |
| **Suchen & Filtern** | Die Suche durchsucht Titel und Nachrichten gemeinsam; kombinierbar mit **Nur Favoriten**, Sortierung, Projektfilter und Datumsbereich (Kalender mit Voreinstellungen & Tastaturnavigation) |
| **Schnellvorschau** | Klicken Sie auf einen Treffer-Ausschnitt oder **Weitere Aktionen → Schnellvorschau**, um den Kontext ohne Wiederherstellung anzusehen |
| **Ansehen oder wiederherstellen** | Auf den Titel klicken, um im archivierten Zustand weiterzulesen/-chatten; Wiederherstellungssymbol oder **Weitere Aktionen → Wiederherstellen und öffnen** wählen |
| **Favorisieren** | Sternsymbol in der Zeile oder im Kontextmenü anklicken und im Ansichtsmenü nach **Nur Favoriten** filtern |
| **Inaktive Chats bereinigen** | Unter **Nicht archiviert** Inaktivitätstage (1–36.500) angeben, Kandidaten prüfen und bestätigen; über **Archivierung rückgängig machen** vor dem Schließen/Neuladen zurücknehmen |
| **Zwischen Arbeitsbereichen verschieben** | Rechtsklick auf eine reguläre Sitzung in der Seitenleiste und **In Arbeitsbereich verschieben** wählen |
| **Verwaiste Subagents bereinigen** | Werden Subagents ohne übergeordnete Sitzung erkannt, im Aufräum-Panel per Klick physisch löschen und Speicherplatz freigeben |
| **Listen-Cache rekonstruieren** | Falls offizielle Listen-Caches fehlen, erscheint bei Bedarf eine Karte zum schreibgeschützten Einlesen der Protokolle und Wiederherstellen der Titel |
| **Endgültig löschen** | Sitzungen auswählen und **Löschen** klicken (oder über das Kontextmenü), um Protokolle und Caches nach Bestätigung dauerhaft zu entfernen |
| **Sitzungs-ID kopieren** | **Sitzungs-ID kopieren** im Menü **Weitere Aktionen** wählen |

### Hinweise

- **Favoriten & Schutz inaktiver Sitzungen**: Favoriten werden vom Host gespeichert und bleiben beim Archivieren oder Wiederherstellen erhalten. Die Bereinigung inaktiver Chats schließt Favoriten, die geöffnete Sitzung, laufende Sitzungen und ausstehende Aktionen automatisch aus; Favoriten lassen sich weiterhin manuell archivieren. Eine automatische Hintergrundarchivierung findet nicht statt.
- **Suchumfang**: Die Volltextsuche umfasst Benutzer- und Assistenten-Nachrichten und schließt Werkzeugausgaben, Anhänge, Reasoning und Systemnachrichten aus. Es gibt keinen persistenten Volltextindex; bei umfangreichen Verläufen empfiehlt sich eine Eingrenzung über Projekt, Datum oder Favoriten.
- **Inhaltsergänzung für die Seitenleistensuche**: Die integrierte Suche prüft ganze Wort-Tokens ohne CJK-Segmentierung oder Wortteilsuche. Ist dieses Plugin aktiv und füllen offizielle Ergebnisse keine Seite (oder ist der Volltextindex deaktiviert), ergänzt es die Suche um exakte Teilstring-Treffer in bis zu den 200 zuletzt aktiven unarchivierten Standardsitzungen (ohne leere, Subagent- oder Nebensitzungen) innerhalb eines kurzen Zeitlimits; ältere Verläufe außerhalb dieses Fensters werden ggf. nicht durchsucht. Der Hinweis zum Eingrenzen bleibt bei Seitenüberschreitung erhalten; bei Fehlern wird still auf die offiziellen Ergebnisse zurückgegriffen.
- **Stapelaktionen & Rückgängigmachen**: Stapel-Archivierung, -Wiederherstellung und -Löschung setzen bei einzelnen Fehlern fort und erlauben das gezielte Wiederholen fehlgeschlagener Einträge. **Archivierung rückgängig machen** ist nur verfügbar, solange die aktuelle Verwaltungsseite geöffnet bleibt. Endgültiges Löschen kann nicht rückgängig gemacht werden.

## Häufig gestellte Fragen (FAQ)

### Warum wird der Eintrag nach der Installation nicht angezeigt?

Starten Sie DSH Web neu, laden Sie die Seite hart neu (`Ctrl+Shift+R`) und prüfen Sie, ob im aktiven Profil installiert wurde. Falls weiterhin kein Eintrag erscheint, prüfen Sie mit folgendem Befehl, ob `ui-workspace-archive-manager` enthalten ist und `cordis.patch.yml` des Profils `workspace`, `session-projection-cache` oder `ui-workspace` nicht deaktiviert:

```powershell
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

dsh --profile web --dump-config
```

### Was ist der Unterschied zwischen Archivieren und endgültigem Löschen?

Archivieren legt eine Unterhaltung ab, sodass Sie sie jederzeit wiederherstellen können. **Endgültiges Löschen kann nicht rückgängig gemacht werden** und entfernt Protokolle, Cache-Einträge und Anhänge der Sitzung (Ihr Projektverzeichnis wird niemals gelöscht). Eine Bestätigung ist immer erforderlich.

## Installation aus dem Quellcode

```sh
cd plugins/dsh-archive-manager
pnpm install --frozen-lockfile
pnpm test
```

## Lizenz

Lizenziert unter der [Apache License 2.0](LICENSE).

[TideDra/dsh-fork-to-workspace](https://github.com/TideDra/dsh-fork-to-workspace) · [MIT](LICENSE.fork-to-workspace)
