---
title: "WorkBuddy-Alternative im Eigenbetrieb: Welche Vertragsdaten verlassen das Firmennetz?"
seoTitle: "Selbst gehostete WorkBuddy-Alternative: Datenflüsse mit MonkeyAI prüfen"
summary: "Ein fiktiver Vertrag zeigt, wie sich Eigenbetrieb, Datenverarbeitung im Firmennetz und Arbeiten ohne Internet getrennt prüfen lassen."
---

Eine PDF-Datei kann auf dem eigenen Server liegen, während ein Absatz daraus an einen externen Modelldienst geht. Wer eine selbst gehostete Alternative zu WorkBuddy sucht, sollte deshalb drei Fragen getrennt beantworten: Wo läuft die Anwendung? Welche Daten verlassen das Netz? Und lässt sich die Aufgabe ohne Internet abschließen?

## Ein Vertrag mit einer bewusst fehlenden Angabe

Erstellen Sie für den Test mit MonkeyAI einen zweiseitigen Mustervertrag mit der Kennung **PO-DEMO-27**. Schreiben Sie auf Seite 2: »Die Zahlung erfolgt innerhalb von 30 Tagen nach Abnahme.« Lassen Sie das Abnahmedatum offen. Bitten Sie mit einem Einkaufskonto um einen Entwurf, der Klausel, Fundstelle und Zahlungstermin nennt. Das Konto braucht dafür weder E-Mails zu versenden noch Einträge in andere Systeme zu schreiben. Ein brauchbarer Entwurf nennt Seite 2 und erklärt, warum sich kein konkretes Fälligkeitsdatum berechnen lässt.

## Den Weg der Klausel verfolgen

- **Speicher:** Ermitteln Sie, wo PDF, extrahierter Text und Sicherungen liegen. Prüfen Sie mit einem unberechtigten Testkonto, ob ihm sowohl der Vertrag als auch der Entwurf verborgen bleiben.
- **Modell und Hilfsdienste:** Sehen Sie nach, welcher Endpunkt den Vertragstext tatsächlich erhält. Berücksichtigen Sie gegebenenfalls Texterkennung und Dienste, die Suchvektoren erstellen.
- **Konnektoren und Protokolle:** Halten Sie Ziel und übermittelte Felder fest. Prüfen Sie, ob Protokolle Vertragspassagen enthalten, wer sie lesen und wer eine Sicherung wiederherstellen darf.

## Erst mit, dann ohne Internet testen

Führen Sie die Aufgabe zunächst mit der vorgesehenen Konfiguration aus. Lassen Sie anschließend in einer freigegebenen Testumgebung den ausgehenden Internetzugang sperren und stellen Sie dieselbe Frage. Bei einem externen Modell kann eine klare Fehlermeldung ohne Ausweichen auf einen anderen Anbieter richtig sein. Offlinefähigkeit belegt sie nicht: Dafür muss der korrekte Entwurf allein mit internen Diensten entstehen. Wiederholen Sie den Versuch nach einem Modell- oder Konnektorwechsel.

Weiterführend: [Bereitstellungsanleitung](https://work.docs.baizhi.cloud), [WorkBuddy-Alternative mit offenem Quellcode](../workbuddy-open-source-alternative/) und [MonkeyAI im Vergleich mit WorkBuddy](../monkeyai-vs-workbuddy/).
