// Épisode 9, hook « défi » : les ondes stationnaires expliquées en moins de 10 s, chrono à l'écran.
// Le moment fort (le schéma d'Hugo) ouvre la vidéo ; l'appli arrive ensuite, comme la réponse à « qui t'a expliqué ? ».
import React from "react";
import { Chrono } from "../engine/Signature";
import { script } from "./distribution";
import { planAide, planDemande, planHugo, planQuestion, planTableau, planVictoire, schema } from "./ep09-commun";

const AVANCE = 0.5; // la carte est déjà là à l'image 0 ; temps de la carte = temps du plan + 0,5 s
const a = (t: number) => t + AVANCE;

export default script(
  "ep09a",
  [
    // l'onde est déjà en train de se dessiner à l'image 0, puis chaque élément arrive avec sa phrase
    planTableau(0, 11.6, schema({ ligne: a(-0.4), haut: a(-0.2), bas: a(2.6), noeuds: a(4.7), ventre: a(6.8), formule: a(8.8), cercles: true }), AVANCE),
    planVictoire(11.6, 13.9),
    planAide(13.9, 16.3),
    planDemande(16.3, 17.9),
    planHugo(17.9, 20.3),
    planQuestion(20.3, 22.6),
  ],
  {
    accroche: true,
    citron: true,
    // le chrono part au « Top ! » et s'arrête à la fin de « Validé ! » (mesuré sur la voix)
    surcouche: <Chrono de={2.2} fin={10.9} jusqua={11.6} y={1420} />,
  },
);
