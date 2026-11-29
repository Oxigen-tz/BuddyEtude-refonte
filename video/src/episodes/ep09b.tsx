// Épisode 9, hook « résultat d'abord » : on ouvre sur le schéma terminé (« Ce schéma m'a débloquée »),
// puis retour en arrière : la galère, l'onglet « Trouver de l'aide », Hugo qui explique.
import { script } from "./distribution";
import { planAide, planDemande, planGalere, planHugo, planQuestion, planTableau, planVictoire, schema } from "./ep09-commun";

export default script(
  "ep09b",
  [
    // image 0 : schéma déjà fait, la formule s'écrit pendant la 1re seconde
    planTableau(0, 3.0, schema({ ligne: 0, haut: 0, bas: 0, noeuds: 0, ventre: 0, formule: 0.45, vite: true, cercles: true }), 0.5),
    planGalere(3.0, 5.7),
    planAide(5.7, 8.2),
    planDemande(8.2, 10.5),
    planHugo(10.5, 13.7),
    planTableau(13.7, 19.0, schema({ ligne: 0.1, haut: 0.4, bas: 1.4, noeuds: 2.6, ventre: 3.3, formule: 3.9 })),
    planVictoire(19.0, 20.6),
    planQuestion(20.6, 22.2),
  ],
  { accroche: true, citron: true },
);
