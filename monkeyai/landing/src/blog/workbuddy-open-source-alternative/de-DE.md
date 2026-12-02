---
title: "Eine Open-Source-Alternative zu WorkBuddy: Hält sich MonkeyAI an Ihre Supportregeln?"
seoTitle: "Open-Source-Alternative zu WorkBuddy: MonkeyAI mit zwei Tickets prüfen"
summary: "Zwei fast identische Supporttickets zeigen, ob eine Teamregel reicht, ein Konnektor nötig ist oder sich eine eigene Codeänderung lohnt."
---

Wer eine Open-Source-Alternative zu WorkBuddy sucht, möchte meist nicht nur Quellcode lesen. Interessanter ist, ob sich eine konkrete Arbeitsregel ändern lässt und nach dem nächsten Update noch funktioniert. Das können Sie mit MonkeyAI ausprobieren, ohne echte Kundentickets zu verwenden.

## Zwei Tickets mit einem Unterschied

Schreiben Sie in T-17: „Der Tabellenexport schlägt fehl.“ In T-18 ergänzen Sie: „Seit dem Update auf Version 3.2.“ Lassen Sie für beide einen Antwortentwurf mit Fehlerbild, Version und nächster Rückfrage erstellen. Bei T-17 fehlt die Version; hier ist eine Rückfrage sinnvoll. Bei T-18 muss 3.2 im Entwurf stehen, ohne erneut danach zu fragen. Keiner der Entwürfe soll eine Ursache erfinden oder verschickt werden.

## Wie tief muss die Anpassung gehen?

- Geht es nur um die Form der Antwort, beginnen Sie mit einer gemeinsamen Regel oder einem Skill. Ein Kollege sollte den Versuch wiederholen können, ohne Ihre Anweisungen abzuschreiben.
- Steht die Version in der Tickethistorie, testen Sie einen Konnektor mit Lesezugriff auf eine Testwarteschlange. Bleibt das Feld leer, muss der Entwurf das kenntlich machen.
- Ist eigener Code nötig, suchen Sie Komponente und Versionsstand im [MonkeyAI-Repository](https://github.com/chaitin/monkeycode). Prüfen Sie die einschlägigen Lizenzen und klären Sie, wer beim nächsten Update beide Tickets erneut prüft und die Änderung gegebenenfalls zurücknimmt.

Heben Sie Entwürfe und Regel gemeinsam auf. So sehen Sie beim nächsten Vergleich, was eine Änderung tatsächlich bewirkt. Geht es stattdessen um den Verarbeitungsort der Tickets, lesen Sie den [Leitfaden zum Selbsthosting](../workbuddy-self-hosted-alternative/) oder den [Vergleich von MonkeyAI und WorkBuddy](../monkeyai-vs-workbuddy/).
