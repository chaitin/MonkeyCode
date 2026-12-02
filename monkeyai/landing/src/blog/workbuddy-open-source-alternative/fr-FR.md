---
title: "Une alternative open source à WorkBuddy : MonkeyAI peut-il suivre vos règles de support ?"
seoTitle: "Alternative open source à WorkBuddy : tester MonkeyAI avec deux tickets"
summary: "Avec deux tickets fictifs, déterminez si une règle partagée suffit, si un connecteur est nécessaire ou si une modification du code mérite d’être maintenue."
---

Pour choisir une alternative open source à WorkBuddy, l’accès au dépôt ne répond pas à tout. Prenez plutôt une consigne que votre équipe de support ajuste régulièrement : pouvez-vous la modifier, la partager et vérifier qu’elle fonctionne encore après une mise à jour ? Voici un essai à réaliser avec MonkeyAI, sans toucher aux demandes de vrais clients.

## Deux tickets presque identiques

Dans T-17, écrivez « L’export du tableur échoue ». Dans T-18, ajoutez « depuis la mise à jour en version 3.2 ». Demandez deux brouillons indiquant le symptôme, la version et la prochaine question à poser. Pour T-17, il faut demander la version ; pour T-18, il faut conserver 3.2 sans redemander l’information. Aucun brouillon ne doit inventer une cause ni être envoyé au client.

## Règle partagée, connecteur ou code ?

- Si seule la forme de la réponse doit changer, essayez une règle ou une compétence partagée. Un collègue doit pouvoir retrouver le résultat sans recopier vos consignes.
- Si la version figure dans l’historique du ticket, essayez un connecteur en lecture seule sur une file de test. Un champ vide doit rester une information manquante, pas devenir une supposition.
- Si le changement exige du code, repérez le composant et la version dans le [dépôt MonkeyAI](https://github.com/chaitin/monkeycode). Vérifiez les licences concernées et désignez la personne qui refera l’essai après la prochaine mise à jour. Elle doit aussi savoir revenir en arrière.

Gardez les deux brouillons et la règle utilisée : ils vous permettront de comparer deux versions sur le même travail. Si votre priorité est de savoir où ces tickets sont traités, consultez notre [guide d’auto-hébergement](../workbuddy-self-hosted-alternative/) ou le [comparatif MonkeyAI et WorkBuddy](../monkeyai-vs-workbuddy/).
