/**
 * [INPUT]: dépend de HomeRecommendation dans ./types.
 * [OUTPUT]: Recommandations françaises (sélection).
 * [POS]: Textes de recommandation en français ; retour à zh-CN si incomplet.
 */
import type { HomeRecommendation } from "./types";

export const recommendations: readonly HomeRecommendation[] = [
  {
    id: 'weekly-report',
    title: 'Un modèle de rapport hebdomadaire réutilisable',
    category: 'Rédaction',
    cover: 'report',
    prompt:
      "Donnez-moi un modèle de rapport hebdomadaire réutilisable : un chef de produit qui rend compte à son responsable direct, avec avancement, indicateurs, risques et plan de la semaine suivante. Ajoutez un exemple de saisie par section, gardez l'ensemble sous 400 mots et terminez par trois conseils de lisibilité.",
  },
  {
    id: 'monthly-review',
    title: 'Comment rédiger un bilan mensuel',
    category: 'Rédaction',
    cover: 'report',
    prompt:
      "Rédigez un bilan mensuel : poste marketing, trois campagnes menées et un nouveau canal testé ce mois-ci. Organisez-le en résultats, indicateurs, problèmes et plan du mois prochain, environ 150 mots par section, sans empiler les adjectifs.",
  },
  {
    id: 'travel-plan',
    title: 'Un itinéraire de trois jours',
    category: 'Voyage',
    cover: 'travel',
    prompt:
      "Planifiez un séjour de trois jours et deux nuits à Lisbonne pour deux personnes, budget d'environ 800 € par personne, en privilégiant la marche et la cuisine locale. Prévoyez deux sites principaux et une alternative par jour, avec transports et suggestions de repas.",
  },
  {
    id: 'trip-packing',
    title: 'Liste de bagages professionnels',
    category: 'Voyage',
    cover: 'travel',
    prompt:
      "Faites-moi une liste de bagages pour un déplacement professionnel de quatre jours : Shanghai en novembre, avec une présentation formelle. Répartissez-la en documents, vêtements, électronique et toilette, sans dépasser huit éléments par catégorie.",
  },
  {
    id: 'data-summary',
    title: 'Résumer des données de ventes',
    category: 'Données',
    cover: 'data',
    prompt:
      "Transformez ces données de ventes mensuelles en synthèse : commencez par trois constats clés, ajoutez une conclusion de moins de 200 mots et terminez par deux prochaines étapes concrètes.",
  },
  {
    id: 'survey-analysis',
    title: 'Analyser des résultats d’enquête',
    category: 'Données',
    cover: 'data',
    prompt:
      "Concevez un cadre d'analyse pour une enquête : 300 réponses valides sur une échelle de Likert à cinq points. Expliquez la méthode de croisement, les contrôles de fiabilité et le choix de chaque visualisation.",
  },
];