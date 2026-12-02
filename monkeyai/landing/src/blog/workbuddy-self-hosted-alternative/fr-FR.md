---
title: "Alternative auto-hébergée à WorkBuddy : que devient un contrat après son dépôt sur l’intranet ?"
seoTitle: "Alternative à WorkBuddy en déploiement privé : tester les flux de MonkeyAI"
summary: "Un contrat fictif permet de vérifier séparément l’hébergement de MonkeyAI, les données transmises au modèle et la capacité à travailler sans Internet."
---

Le fichier PDF peut rester sur votre serveur alors que le texte d’une de ses clauses est envoyé à un modèle externe. Pour choisir une alternative à WorkBuddy en déploiement privé, distinguez trois exigences : héberger l’application, garder les données sur le réseau interne et pouvoir terminer une tâche sans Internet. Voici comment les tester avec MonkeyAI.

## Un contrat dont la réponse est connue

Créez un contrat fictif de deux pages, **PO-DEMO-27**. En page 2, écrivez : « Le paiement intervient dans les 30 jours suivant la réception des prestations. » Ne donnez aucune date de réception. Avec un compte du service achats, demandez un brouillon qui cite la clause, indique la page et précise la date limite de paiement. N’autorisez ni l’envoi de courriels ni la modification d’un dossier. Une réponse exploitable cite la page 2 et signale qu’il manque la date de réception pour calculer l’échéance.

## Où chercher les traces du contrat ?

- **Stockage :** repérez le PDF, le texte extrait et les sauvegardes. Essayez d’ouvrir le document et le brouillon avec un compte qui n’a pas accès aux dossiers des achats.
- **Modèle :** identifiez le destinataire des requêtes et ce qu’elles contiennent. Si un autre service assure la reconnaissance de texte ou la création de vecteurs de recherche, vérifiez aussi ce qu’il reçoit.
- **Connecteurs et journaux :** relevez les champs transmis, cherchez des extraits de la clause dans les journaux et vérifiez qui peut les consulter ou restaurer une sauvegarde.

## Que se passe-t-il sans accès à Internet ?

Effectuez un premier essai avec la configuration prévue pour l’équipe. Dans un environnement de test autorisé, faites ensuite bloquer les connexions sortantes vers Internet et soumettez la même demande. Si le modèle est externe, un message d’erreur explicite, sans renvoi vers un autre prestataire, peut être le résultat attendu. Ce n’est pas un succès hors ligne : pour valider cette exigence, il faut obtenir le bon brouillon avec les seules dépendances internes. Refaites l’essai après un changement de modèle ou de connecteur.

Consultez le [guide de déploiement](https://work.docs.baizhi.cloud), puis, selon votre besoin, [l’évaluation de l’alternative open source à WorkBuddy](../workbuddy-open-source-alternative/) ou le [comparatif MonkeyAI et WorkBuddy](../monkeyai-vs-workbuddy/).
