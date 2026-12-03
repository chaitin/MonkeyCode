---
title: "Alternative auto-hébergée à WorkBuddy : que devient un contrat après son dépôt sur l’intranet ?"
seoTitle: "Alternative à WorkBuddy en déploiement privé : tester les flux de MonkeyAI"
summary: "Un contrat fictif permet de vérifier séparément l’hébergement de MonkeyAI, les données transmises au modèle et la capacité à travailler sans Internet."
---

Le fichier PDF peut rester sur votre serveur alors que le texte d’une de ses clauses est envoyé à un modèle externe. Pour choisir une alternative à WorkBuddy en déploiement privé, distinguez trois exigences : héberger l’application, garder les données sur le réseau interne et pouvoir terminer une tâche sans Internet. Voici comment les tester avec MonkeyAI.

## Un contrat dont la réponse est connue

Créez un contrat fictif de deux pages, **PO-DEMO-27**. En page 2, écrivez : « Le paiement intervient dans les 30 jours suivant la réception des prestations. » Ne donnez aucune date de réception. Avec un compte du service achats, demandez un brouillon qui cite la clause, indique la page et précise la date limite de paiement. N’autorisez ni l’envoi de courriels ni la modification d’un dossier. Une réponse exploitable cite la page 2 et signale qu’il manque la date de réception pour calculer l’échéance.

## Où chercher les traces du contrat ?

| Point à vérifier | Informations à relever |
| --- | --- |
| Stockage | Où sont conservés le fichier original, le texte extrait et les sauvegardes ? Quels comptes peuvent les consulter ? |
| Traitement par le modèle | Quel service a traité la demande ? A-t-il reçu la question seule, un extrait ou la pièce jointe complète ? Vérifiez aussi les services de reconnaissance de texte et de vectorisation, le cas échéant. |
| Appels aux outils | Désactivez les connecteurs superflus. Activez les autres au fur et à mesure et notez la destination et les champs transmis à chaque appel. Une réponse exacte ne suffit pas à prouver que les données sont restées sur le réseau. |
| Journaux et restauration | Les journaux contiennent-ils des extraits du contrat ? Qui peut les lire ? Après restauration d’une sauvegarde dans un environnement isolé, les mêmes restrictions d’accès sont-elles toujours en vigueur ? |

Refaites aussi la demande avec un compte de test qui n’a pas accès au contrat. Vérifiez que la réponse ne révèle aucun passage du document.

## Que se passe-t-il sans accès à Internet ?

Effectuez un premier essai avec la configuration prévue pour l’équipe. Dans un environnement de test autorisé, faites ensuite bloquer les connexions sortantes vers Internet et soumettez la même demande. Si le modèle est externe, un message d’erreur explicite, sans renvoi vers un autre prestataire, peut être le résultat attendu. Ce n’est pas un succès hors ligne : pour valider cette exigence, il faut obtenir le bon brouillon avec les seules dépendances internes. Refaites l’essai après un changement de modèle ou de connecteur.

Consultez la [présentation de l’auto-hébergement de MonkeyAI](../../#deployment), puis, selon votre besoin, [l’évaluation de l’alternative open source à WorkBuddy](../workbuddy-open-source-alternative/) ou le [comparatif MonkeyAI et WorkBuddy](../monkeyai-vs-workbuddy/).
