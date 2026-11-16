/**
 * [INPUT]: dépend de HomeGreetingPeriod dans ./types.
 * [OUTPUT]: Accueils français couvrant toutes les périodes ; sélection.
 * [POS]: Réserve de textes créatifs en français.
 * [PROTOCOL]: Les périodes doivent correspondre à zh-CN (5-11 / 11-14 / 14-18 / 18-23 / 23-5).
 */
import type { HomeGreetingPeriod } from "./types";
const PERIODS = [
  { startHour: 5, endHour: 11 },
  { startHour: 11, endHour: 14 },
  { startHour: 14, endHour: 18 },
  { startHour: 18, endHour: 23 },
  { startHour: 23, endHour: 5 },
];

function build(
  copy: string[][],
): HomeGreetingPeriod[] {
  return PERIODS.map((period, index) => ({
    ...period,
    greetings: [{ headline: copy[index][0], subtitles: copy[index].slice(1) }],
  }));
}

export const greetings: readonly HomeGreetingPeriod[] = build([
  [
    "Pas encore réveillé ? Je m'en occupe.",
    "Dites-le à votre téléphone, l'ordinateur s'en charge, réveillez-vous doucement.",
    "Quelques mots suffisent, pas besoin d'être parfait.",
  ],
  [
    'Transmettez avant la pause déjeuner.',
    "Envoyez depuis votre téléphone et allez manger.",
    'Vérifiez la progression à votre retour.',
  ],
  [
    "Début d'après-midi, c'est le bon moment pour avancer.",
    'Laissez les tâches répétitives à l’ordinateur, gardez les décisions.',
    'Décrivez la tâche sur votre téléphone, elle avance en parallèle.',
  ],
  [
    'On s’arrête là pour aujourd’hui.',
    'Expédiez les petites tâches depuis votre téléphone et déconnectez-vous.',
    'Suivez la progression sur ordinateur et couchez-vous tôt.',
  ],
  [
    'Ne forcez pas cette nuit.',
    'Transmettez et regardez demain.',
    "L'ordinateur peut continuer, allez dormir.",
  ],
]);